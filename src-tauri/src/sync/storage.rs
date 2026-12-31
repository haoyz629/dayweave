use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{
    blocking::{Client, RequestBuilder},
    Method, Url,
};
use rusty_s3::{actions::ListObjectsV2, Bucket, Credentials, S3Action, UrlStyle};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{io::Read, time::Duration};
type Result<T> = std::result::Result<T, String>;
const BAD: &str = "存储服务返回了无法识别的数据，请检查地址和权限";
const INVALID: &str = "请检查存储地址、目录和账号信息";
const TTL: Duration = Duration::from_secs(120);

#[derive(Serialize, Deserialize, Clone, PartialEq, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub provider: String,
    pub endpoint: String,
    pub user: String,
    pub prefix: String,
    pub bucket: String,
    pub region: String,
    pub virtual_host: bool,
    pub repo: String,
    pub branch: String,
    pub device_name: String,
}
impl Config {
    pub fn git(&self) -> bool {
        matches!(self.provider.as_str(), "github" | "gitee")
    }
    pub fn same_location(&self, other: &Self) -> bool {
        self.provider == other.provider
            && self.prefix == other.prefix
            && self.repo == other.repo
            && self.branch == other.branch
            && self.bucket == other.bucket
            && self.endpoint.trim_end_matches('/') == other.endpoint.trim_end_matches('/')
    }
}
pub trait Store {
    fn list(&self, path: &str) -> Result<Vec<String>>;
    fn get(&self, path: &str) -> Result<Option<Vec<u8>>>;
    fn create(&self, path: &str, data: &[u8]) -> Result<()>;
    fn ensure(&self, path: &str) -> Result<()>;
}
enum Backend {
    Dav(Url),
    S3(Bucket, Credentials),
    Git(String),
}
pub struct Remote<'a> {
    cfg: &'a Config,
    client: Client,
    backend: Backend,
    secret: &'a str,
    prefix: String,
    branch_sha: Option<String>,
}
fn safe_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() < 300
        && path.split('/').all(|p| {
            !p.is_empty()
                && !matches!(p, "." | "..")
                && p.chars().all(|c| c.is_alphanumeric() || "_-.".contains(c))
        })
}
fn endpoint(input: &str) -> Result<Url> {
    let u = Url::parse(&format!("{}/", input.trim_end_matches('/'))).map_err(|_| INVALID)?;
    if u.scheme() != "https"
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
    {
        return Err("请使用不含账号、密码和查询参数的 HTTPS 地址".into());
    }
    Ok(u)
}
fn request(req: RequestBuilder, allowed: &[u16]) -> Result<(u16, Vec<u8>)> {
    let rsp = req
        .send()
        .map_err(|_| "无法连接存储服务，请检查网络和证书")?;
    let status = rsp.status().as_u16();
    if !rsp.status().is_success() && !allowed.contains(&status) {
        return Err(match status {
            401 | 403 => "云端授权失败或权限不足，请检查凭据、访问范围及限额".into(),
            409 | 412 | 422 => "远端文件已存在或分支有变动，请重新同步".into(),
            429 => format!(
                "请求过于频繁，请稍后再试（{} 秒）",
                rsp.headers()
                    .get("retry-after")
                    .and_then(|h| h.to_str().ok())
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(600)
            ),
            300..=399 => "存储地址发生跳转，请直接填写最终的 HTTPS 地址".into(),
            _ => format!("云端请求失败（HTTP {status}）"),
        });
    }
    let mut bytes = vec![];
    rsp.take(8 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| BAD)?;
    if bytes.len() > 8 * 1024 * 1024 {
        return Err("云端响应过大，请检查同步目录".into());
    }
    Ok((status, bytes))
}
fn json_data(bytes: &[u8]) -> Result<Value> {
    serde_json::from_slice(bytes).map_err(|_| BAD.into())
}
fn build_client() -> Result<Client> {
    Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(40))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Dayweave-Sync/1")
        .build()
        .map_err(|_| INVALID.into())
}
fn auth_req(cfg: &Config, secret: &str, r: RequestBuilder) -> RequestBuilder {
    match cfg.provider.as_str() {
        "webdav" => r.basic_auth(&cfg.user, Some(secret)),
        "gitee" => r.header("Authorization", format!("token {secret}")),
        _ => r.bearer_auth(secret),
    }
}
fn git_repo_url(cfg: &Config) -> Result<String> {
    if !safe_path(&cfg.repo) || cfg.repo.split('/').count() != 2 || !safe_path(&cfg.branch) {
        return Err(INVALID.into());
    }
    let api = match cfg.provider.as_str() {
        "github" => "https://api.github.com",
        "gitee" => "https://gitee.com/api/v5",
        _ => return Err(INVALID.into()),
    };
    Ok(format!("{api}/repos/{}", cfg.repo))
}
fn git_branch_sha_at(
    client: &Client,
    cfg: &Config,
    secret: &str,
    repo: &str,
) -> Result<Option<String>> {
    let branch = Url::parse(&format!("{repo}/branches/{}", cfg.branch)).map_err(|_| INVALID)?;
    let (_, body) = request(auth_req(cfg, secret, client.get(branch)), &[])?;
    let info = json_data(&body)?;
    Ok(info["commit"]["sha"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from))
}
pub(crate) fn git_branch_sha(cfg: &Config, secret: &str) -> Result<Option<String>> {
    if !safe_path(&cfg.prefix)
        || secret.trim().is_empty()
        || cfg.device_name.trim().is_empty()
        || cfg.device_name.chars().count() > 48
    {
        return Err(INVALID.into());
    }
    let repo = git_repo_url(cfg)?;
    let client = build_client()?;
    git_branch_sha_at(&client, cfg, secret, &repo)
}

impl<'a> Remote<'a> {
    pub fn connect(cfg: &'a Config, secret: &'a str) -> Result<Self> {
        if !safe_path(&cfg.prefix)
            || secret.trim().is_empty()
            || cfg.device_name.trim().is_empty()
            || cfg.device_name.chars().count() > 48
        {
            return Err(INVALID.into());
        }
        let client = build_client()?;
        let backend = match cfg.provider.as_str() {
            "webdav" if !cfg.user.is_empty() => Backend::Dav(endpoint(&cfg.endpoint)?),
            "s3" if !cfg.user.is_empty()
                && !cfg.region.is_empty()
                && safe_path(&cfg.bucket)
                && !cfg.bucket.contains('/') =>
            {
                let style = if cfg.virtual_host {
                    UrlStyle::VirtualHost
                } else {
                    UrlStyle::Path
                };
                let bucket = Bucket::new(
                    endpoint(&cfg.endpoint)?,
                    style,
                    cfg.bucket.clone(),
                    cfg.region.clone(),
                )
                .map_err(|_| INVALID)?;
                Backend::S3(
                    bucket,
                    Credentials::new(cfg.user.clone(), secret.to_string()),
                )
            }
            "github" | "gitee" => Backend::Git(git_repo_url(cfg)?),
            _ => return Err(INVALID.into()),
        };
        let mut r = Self {
            cfg,
            client,
            backend,
            secret,
            prefix: format!("{}/dayweave-v1", cfg.prefix),
            branch_sha: None,
        };
        match &r.backend {
            Backend::Git(repo) => {
                let info = json_data(&request(r.auth(r.client.get(repo)), &[])?.1)?;
                if info["private"] != true {
                    return Err("为保护个人数据，请选择专用私有仓库".into());
                }
                r.branch_sha = git_branch_sha_at(&r.client, cfg, secret, repo)?;
            }
            Backend::Dav(url) => {
                request(
                    r.auth(
                        r.client
                            .request(Method::from_bytes(b"PROPFIND").unwrap(), url.clone()),
                    )
                    .header("Depth", "0"),
                    &[],
                )?;
            }
            Backend::S3(..) => {
                r.list("")?;
            }
        }
        Ok(r)
    }
    pub(crate) fn branch_sha(&self) -> Option<&str> {
        self.branch_sha.as_deref()
    }
    fn auth(&self, r: RequestBuilder) -> RequestBuilder {
        auth_req(self.cfg, self.secret, r)
    }
    fn path(&self, part: &str) -> Result<String> {
        if part.is_empty() {
            return Ok(self.prefix.clone());
        }
        if !safe_path(part) {
            return Err(INVALID.into());
        }
        Ok(format!("{}/{part}", self.prefix))
    }
    fn git_read(&self, repo: &str, path: &str) -> Result<Option<Value>> {
        let (s, b) = request(
            self.auth(self.client.get(format!("{repo}/contents/{path}")))
                .query(&[("ref", &self.cfg.branch)]),
            &[404],
        )?;
        if s == 404 {
            return Ok(None);
        }
        Ok(Some(json_data(&b)?))
    }
}
#[derive(Deserialize)]
struct DavList {
    #[serde(rename = "response")]
    rows: Vec<DavItem>,
}
#[derive(Deserialize)]
struct DavItem {
    href: String,
}
fn dav_names(b: &[u8]) -> Result<Vec<String>> {
    let resp: DavList = quick_xml::de::from_reader(b).map_err(|_| BAD)?;
    Ok(resp
        .rows
        .into_iter()
        .filter_map(|item| {
            item.href
                .trim_end_matches('/')
                .rsplit('/')
                .next()
                .map(str::to_owned)
        })
        .collect())
}
impl Store for Remote<'_> {
    fn ensure(&self, path: &str) -> Result<()> {
        if let Backend::Dav(base) = &self.backend {
            let mut u = base.clone();
            for dir in self.path(path)?.split('/') {
                u = u.join(&format!("{dir}/")).map_err(|_| INVALID)?;
                request(
                    self.auth(
                        self.client
                            .request(Method::from_bytes(b"MKCOL").unwrap(), u.clone()),
                    ),
                    &[405, 409],
                )?;
            }
        }
        Ok(())
    }
    fn list(&self, path: &str) -> Result<Vec<String>> {
        let path = self.path(path)?;
        match &self.backend {
            Backend::Dav(base) => {
                let url = base.join(&format!("{path}/")).map_err(|_| INVALID)?;
                let (s, b) = request(
                    self.auth(
                        self.client
                            .request(Method::from_bytes(b"PROPFIND").unwrap(), url),
                    )
                    .header("Depth", "1")
                    .header("Content-Type", "application/xml")
                    .body("<propfind xmlns=\"DAV:\"><prop><resourcetype/></prop></propfind>"),
                    &[404],
                )?;
                if s == 404 {
                    return Ok(vec![]);
                }
                dav_names(&b)
            }
            Backend::S3(bucket, cred) => {
                let prefix = format!("{path}/");
                let mut token = None;
                let mut all = vec![];
                for _ in 0..256 {
                    let mut action = bucket.list_objects_v2(Some(cred));
                    action.with_prefix(&prefix[..]);
                    action.with_delimiter("/");
                    if let Some(t) = token.take() {
                        action.with_continuation_token(t);
                    }
                    let (_, b) = request(self.client.get(action.sign(TTL)), &[])?;
                    let page = ListObjectsV2::parse_response(b).map_err(|_| BAD)?;
                    for key in page
                        .common_prefixes
                        .into_iter()
                        .map(|v| v.prefix)
                        .chain(page.contents.into_iter().map(|v| v.key))
                    {
                        all.push(
                            key.strip_prefix(&prefix)
                                .ok_or(BAD)?
                                .trim_end_matches('/')
                                .to_string(),
                        );
                    }
                    token = page.next_continuation_token;
                    if token.is_none() {
                        return Ok(all);
                    }
                }
                Err("云端目录过大，请检查配置".into())
            }
            Backend::Git(repo) => {
                let Some(v) = self.git_read(repo, &path)? else {
                    return Ok(vec![]);
                };
                let files = v.as_array().ok_or(BAD)?;
                if files.len() >= 1000 {
                    return Err("云端目录可能被截断，已停止同步".into());
                }
                files
                    .iter()
                    .map(|f| {
                        f["name"]
                            .as_str()
                            .map(String::from)
                            .ok_or_else(|| BAD.to_string())
                    })
                    .collect()
            }
        }
    }
    fn get(&self, path: &str) -> Result<Option<Vec<u8>>> {
        let path = self.path(path)?;
        let req = match &self.backend {
            Backend::Dav(url) => self.auth(self.client.get(url.join(&path).map_err(|_| INVALID)?)),
            Backend::S3(bucket, cred) => self
                .client
                .get(bucket.get_object(Some(cred), &path).sign(TTL)),
            Backend::Git(repo) => {
                let Some(v) = self.git_read(repo, &path)? else {
                    return Ok(None);
                };
                let content = v["content"].as_str().ok_or(BAD)?.replace(['\r', '\n'], "");
                return Ok(Some(STANDARD.decode(content).map_err(|_| BAD)?));
            }
        };
        let (s, b) = request(req, &[404])?;
        Ok((s != 404).then_some(b))
    }
    fn create(&self, path: &str, data: &[u8]) -> Result<()> {
        let path = self.path(path)?;
        let req = match &self.backend {
            Backend::Dav(url) => self
                .auth(self.client.put(url.join(&path).map_err(|_| INVALID)?))
                .header("If-None-Match", "*")
                .body(data.to_vec()),
            Backend::S3(bucket, cred) => self
                .client
                .put(bucket.put_object(Some(cred), &path).sign(TTL))
                .header("If-None-Match", "*")
                .body(data.to_vec()),
            Backend::Git(repo) => {
                let method = if self.cfg.provider == "github" {
                    Method::PUT
                } else {
                    Method::POST
                };
                self.auth(self.client.request(method,format!("{repo}/contents/{path}"))).json(&json!({"branch":self.cfg.branch,"message":"Dayweave sync","content":STANDARD.encode(data)}))
            }
        };
        request(req, &[])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    // Exercise the real request builders and response parsers against a local
    // one-use endpoint. Production endpoint validation continues to require TLS.
    fn fake(responses: Vec<&'static str>) -> (Url, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        (
            url,
            std::thread::spawn(move || {
                let mut seen = vec![];
                for payload in responses {
                    let (mut stream, _) = listener.accept().unwrap();
                    let mut r = BufReader::new(&stream);
                    let mut line = String::new();
                    let mut len = 0;
                    loop {
                        let mut l = String::new();
                        if r.read_line(&mut l).unwrap() == 0 || l == "\r\n" {
                            break;
                        }
                        if let Some(s) = l.to_lowercase().strip_prefix("content-length: ") {
                            len = s.trim().parse::<usize>().unwrap();
                        }
                        line.push_str(&l);
                    }
                    let mut body = vec![0; len];
                    r.read_exact(&mut body).unwrap();
                    line.push_str(std::str::from_utf8(&body).unwrap());
                    seen.push(line);
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        payload.len(),
                        payload
                    )
                    .unwrap();
                }
                seen
            }),
        )
    }
    fn mock(cfg: &Config, backend: Backend) -> Remote<'_> {
        Remote {
            cfg,
            backend,
            prefix: "root".into(),
            secret: "demo-only",
            branch_sha: None,
            client: Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(3))
                .build()
                .unwrap(),
        }
    }
    #[test]
    fn dav_namespace_directory_and_create_only() {
        let (url, server) = fake(vec![
            r#"<D:multistatus xmlns:D="DAV:"><D:response><D:href>/root/</D:href></D:response><D:response><D:href>/root/one.dw</D:href></D:response></D:multistatus>"#,
            "",
            "test",
        ]);
        let c = Config {
            provider: "webdav".into(),
            user: "test".into(),
            ..Default::default()
        };
        let r = mock(&c, Backend::Dav(url));
        assert!(r.list("").unwrap().contains(&"one.dw".to_string()));
        r.create("one.dw", b"test").unwrap();
        assert_eq!(r.get("one.dw").unwrap().unwrap(), b"test");
        let requests = server.join().unwrap();
        assert!(requests[0].starts_with("PROPFIND /root/ "));
        assert!(requests[1].to_lowercase().contains("if-none-match: *"));
        assert!(requests[2].to_lowercase().contains("authorization: basic"));
        for raw in [
            "http://example.com",
            "https://user:pass@example.com",
            "https://example.com?key=param",
        ] {
            assert!(endpoint(raw).is_err());
        }
        assert!(!safe_path("a/../dir"));
    }
    #[test]
    fn s3_paging_prefix_signed_upload() {
        let (url,server)=fake(vec![
            "<ListBucketResult><CommonPrefixes><Prefix>root/first/</Prefix></CommonPrefixes><NextContinuationToken>second</NextContinuationToken></ListBucketResult>",
            "<ListBucketResult><CommonPrefixes><Prefix>root/second/</Prefix></CommonPrefixes></ListBucketResult>","","test"]);
        let c = Config {
            provider: "s3".into(),
            ..Default::default()
        };
        let r = mock(
            &c,
            Backend::S3(
                Bucket::new(url, UrlStyle::Path, "bucket", "us-east-1").unwrap(),
                Credentials::new("test", "dummy"),
            ),
        );
        assert_eq!(r.list("").unwrap(), ["first", "second"]);
        r.create("one.dw", b"test").unwrap();
        assert_eq!(r.get("one.dw").unwrap().unwrap(), b"test");
        let requests = server.join().unwrap();
        assert!(requests[1].contains("continuation-token=second"));
        assert!(requests[2].starts_with("PUT /bucket/root/one.dw?"));
        assert!(requests[2].contains("X-Amz-Signature="));
    }
    #[test]
    fn git_private_contents_file_methods_and_branch() {
        for (name, method) in [("github", "PUT"), ("gitee", "POST")] {
            let (url, server) = fake(vec![
                r#"[{"name":"one.dw"}]"#,
                "{}",
                r#"{"content":"dGVzdA=="}"#,
            ]);
            let c = Config {
                provider: name.into(),
                branch: "main".into(),
                ..Default::default()
            };
            let store = mock(&c, Backend::Git(format!("{url}repos/demo/notes")));
            assert_eq!(store.list("").unwrap(), ["one.dw"]);
            store.create("one.dw", b"test").unwrap();
            assert_eq!(store.get("one.dw").unwrap().unwrap(), b"test");
            let requests = server.join().unwrap();
            assert!(requests[1]
                .starts_with(&format!("{method} /repos/demo/notes/contents/root/one.dw ")));
            assert!(requests[1].contains("\"branch\":\"main\""));
            assert!(requests[2].contains("ref=main"));
            assert!(!requests[2].lines().next().unwrap().contains("demo-only"));
        }
    }
    fn fake_http(
        responses: Vec<(u16, &'static str, &'static str)>,
    ) -> (Url, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        (
            url,
            std::thread::spawn(move || {
                let mut seen = vec![];
                for (status, extra_headers, payload) in responses {
                    let (mut stream, _) = listener.accept().unwrap();
                    let mut r = BufReader::new(&stream);
                    let mut line = String::new();
                    let mut len = 0;
                    loop {
                        let mut l = String::new();
                        if r.read_line(&mut l).unwrap() == 0 || l == "\r\n" {
                            break;
                        }
                        if let Some(s) = l.to_lowercase().strip_prefix("content-length: ") {
                            len = s.trim().parse::<usize>().unwrap();
                        }
                        line.push_str(&l);
                    }
                    let mut body = vec![0; len];
                    r.read_exact(&mut body).unwrap();
                    line.push_str(std::str::from_utf8(&body).unwrap());
                    seen.push(line);
                    let reason = match status {
                        200 => "OK",
                        401 => "Unauthorized",
                        429 => "Too Many Requests",
                        _ => "Error",
                    };
                    write!(
                        stream,
                        "HTTP/1.1 {status} {reason}\r\n{extra_headers}Content-Length: {}\r\nConnection: close\r\n\r\n{}",
                        payload.len(),
                        payload
                    )
                    .unwrap();
                }
                seen
            }),
        )
    }
    #[test]
    fn git_branch_sha_fast_path_parses_and_reports_errors() {
        let client = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap();
        for (provider, auth_prefix, sha) in [
            ("github", "authorization: bearer demo-only", "abc12345"),
            ("gitee", "authorization: token demo-only", "def67890"),
        ] {
            let body = if provider == "github" {
                r#"{"name":"main","commit":{"sha":"abc12345"}}"#
            } else {
                r#"{"name":"main","commit":{"sha":"def67890"}}"#
            };
            let (url, server) = fake_http(vec![
                (200, "", body),
                (200, "", r#"{"name":"main","commit":{"sha":"   "}}"#),
                (200, "", r#"{"name":"main"}"#),
                (200, "", "not-json"),
                (401, "", r#"{"message":"bad credentials"}"#),
                (429, "Retry-After: 90\r\n", r#"{"message":"rate limited"}"#),
            ]);
            let cfg = Config {
                provider: provider.into(),
                repo: "demo/notes".into(),
                branch: "main".into(),
                prefix: "dayweave".into(),
                device_name: "Office".into(),
                ..Default::default()
            };
            let repo = format!("{url}repos/demo/notes");
            assert_eq!(
                git_branch_sha_at(&client, &cfg, "demo-only", &repo).unwrap(),
                Some(sha.into())
            );
            assert_eq!(
                git_branch_sha_at(&client, &cfg, "demo-only", &repo).unwrap(),
                None
            );
            assert_eq!(
                git_branch_sha_at(&client, &cfg, "demo-only", &repo).unwrap(),
                None
            );
            assert!(git_branch_sha_at(&client, &cfg, "demo-only", &repo).is_err());
            let err_401 = git_branch_sha_at(&client, &cfg, "demo-only", &repo).unwrap_err();
            assert!(err_401.contains("授权失败"));
            let err_429 = git_branch_sha_at(&client, &cfg, "demo-only", &repo).unwrap_err();
            assert!(err_429.contains("90 秒"));
            let requests = server.join().unwrap();
            assert_eq!(requests.len(), 6);
            assert!(requests[0].starts_with("GET /repos/demo/notes/branches/main "));
            assert!(requests[0].to_lowercase().contains(auth_prefix));
        }

        let bad_cfg = Config {
            provider: "webdav".into(),
            repo: "demo/notes".into(),
            branch: "main".into(),
            prefix: "dayweave".into(),
            device_name: "Office".into(),
            ..Default::default()
        };
        assert!(git_branch_sha(&bad_cfg, "demo-only").is_err());
        let empty_secret_cfg = Config {
            provider: "github".into(),
            repo: "demo/notes".into(),
            branch: "main".into(),
            prefix: "dayweave".into(),
            device_name: "Office".into(),
            ..Default::default()
        };
        assert!(git_branch_sha(&empty_secret_cfg, "   ").is_err());
    }
}
