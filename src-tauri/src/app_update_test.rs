use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    thread,
    time::Duration,
};

use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri_plugin_updater::Error;

use crate::app_update::{download_with_fallback, updater_builder};

#[test]
fn signed_download_accepts_only_unmodified_bytes_for_the_announced_version() {
    // An inert payload signed by Tauri CLI 2.13 with a disposable test key.
    const PUBLIC_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEI0NkRFQjAwQzJBNEIzNzgKUldSNHM2VENBT3R0dEdLcnNQTGZCT3d6UUNsYzkxLzlKQzNGdWtMZm1ZNStnYzJYaU1meGZTb20K";
    const SIGNATURE: &str = concat!(
        "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSNHM2VENBT3R0dElSK2pTaDJQMU1oSDllTmZwS0lXUUllUHM3K3g2SExNRUlxREc4Zm1UanZMWlNVUjEzdm9TMnR1OXp6VkNEL3c1YW10YjVuaFJJZ2FPMlFPamVFS1FZPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2MTkzOTI0CWZpbGU6",
        "ZGF5d2VhdmVfMC4yLjVfeDY0LXNldHVwLmV4ZQl2ZXJzaW9uOjAuMi41CmdETlV2Vy9uV0p5T3pMODk2MVBYRDBMU0QzUnYyVW8weFVSY1BhQUpNYjZ4S29qUEJhaXJrUnBBQlV4aXY1N0w4TnUydFdwTWIxbWJPM0I2QllDRURRPT0K"
    );
    const PAYLOAD: &[u8] = b"dayweave updater test bytes";

    let mut context = mock_context(noop_assets());
    // Keep the installed version fixed so production version bumps don't change the fixture.
    context.package_info_mut().version = "0.2.4".parse().unwrap();
    let mut config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    config["plugins"]["updater"]["pubkey"] = PUBLIC_KEY.into();
    config["plugins"]["updater"]["dangerousInsecureTransportProtocol"] = true.into();
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".into(), config["plugins"]["updater"].clone());
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();

    let run = |version: &str, payload: Option<&'static [u8]>, proxy_payload: Option<&'static [u8]>| {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let target = tauri_plugin_updater::target().unwrap();
        let manifest = serde_json::json!({
            "version": version,
            "platforms": { (target): {"url": format!("{base}/setup.exe"), "signature": SIGNATURE} }
        }).to_string();
        let server = thread::spawn(move || {
            let responses = std::iter::once(("/latest.json", manifest.as_bytes()))
                .chain(proxy_payload.map(|bytes| ("/proxy/setup.exe", bytes)))
                .chain(payload.map(|bytes| ("/setup.exe", bytes)));
            for (path, bytes) in responses {
                let (mut connection, _) = listener.accept().unwrap();
                connection.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                let mut reader = BufReader::new(&mut connection);
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                assert!(line.starts_with(&format!("GET {path} ")));
                while !line.trim().is_empty() {
                    line.clear();
                    reader.read_line(&mut line).unwrap();
                }
                write!(connection, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len()).unwrap();
                connection.write_all(bytes).unwrap();
            }
        });
        let result = tauri::async_runtime::block_on(async {
            let updater = updater_builder(app.handle(), format!("{base}/latest.json").parse().unwrap())
                .unwrap().no_proxy().timeout(Duration::from_secs(3)).build().unwrap();
            let update = updater.check().await.unwrap();
            if let Some(update) = update {
                if proxy_payload.is_some() {
                    let proxy_url = format!("{base}/proxy/setup.exe").parse().unwrap();
                    let direct = update.clone();
                    let mut proxy_update = update;
                    proxy_update.signature = "invalid proxy signature".into();
                    let (_, verified) = download_with_fallback(proxy_update, proxy_url, || {
                        std::future::ready(Ok(Some(direct)))
                    }).await.unwrap();
                    Some(Ok(verified))
                } else {
                    Some(update.download(|_, _| {}, || {}).await)
                }
            } else {
                assert!(payload.is_none());
                None
            }
        });
        assert_eq!(result.is_some(), payload.is_some());
        server.join().unwrap();
        result
    };

    assert_eq!(run("0.2.5", Some(PAYLOAD), None).unwrap().unwrap(), PAYLOAD);
    assert_eq!(run("0.2.5", Some(PAYLOAD), Some(b"tampered")).unwrap().unwrap(), PAYLOAD);
    assert!(matches!(run("0.2.5", Some(b"tampered"), None), Some(Err(Error::Minisign(_)))));
    assert!(matches!(run("9.0.0", Some(PAYLOAD), None), Some(Err(Error::SignedVersionMismatch { .. }))));
    for version in ["0.2.4", "0.2.3", "0.2.5-beta.1"] {
        assert!(run(version, None, None).is_none(), "{version} must not be offered");
    }
}
