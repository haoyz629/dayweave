//! Local-first workspace sync. The worker never holds the application database mutex
//! during network requests, credential access, password derivation, or file dialogs.
use super::*;
use crypto::{Header, Key};
use merge::{Conflict, Ledger, Rows};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value as Json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use storage::{Config, Remote, Store};
use zeroize::Zeroizing;

mod commands;
mod crypto;
mod merge;
mod rows;
mod storage;
#[cfg(test)]
mod tests;
mod wire;
pub(crate) use commands::*;

const STALE: &str = "数据在同步期间发生了变化，已保留本地修改，请重新同步";
const CREDENTIAL: &str = "无法访问系统凭据库，请解锁系统凭据或重新配置同步";
const INVALID: &str = "无法读取本机同步记录，请先备份本机数据";
const BUSY: &str = "正在同步，请稍后再试";
fn msg(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(crate) fn init(db: &Connection) -> AppResult<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS cloud_state(
        id INTEGER PRIMARY KEY CHECK(id=1), session TEXT NOT NULL, config TEXT NOT NULL,
        auto INTEGER NOT NULL DEFAULT 0, restored INTEGER NOT NULL DEFAULT 0,
        rev INTEGER NOT NULL DEFAULT 0, last_ok TEXT, conflicts TEXT NOT NULL DEFAULT '[]');
        CREATE TABLE IF NOT EXISTS cloud_outbox(seq INTEGER PRIMARY KEY,bytes BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS cloud_dirty(entity TEXT NOT NULL PRIMARY KEY);",
    )?;
    // TEMP triggers are local to this connection. They also see bulk updates,
    // cascade deletes, MCP writes, and automatic trash expiry in the same transaction.
    for &(table, _) in TABLES {
        for (op, row) in [("INSERT", "NEW"), ("UPDATE", "NEW"), ("DELETE", "OLD")] {
            db.execute_batch(&format!(
                "CREATE TEMP TRIGGER IF NOT EXISTS cloud_{table}_{op}
            AFTER {op} ON main.{table} WHEN EXISTS(SELECT 1 FROM cloud_state)
            BEGIN UPDATE cloud_revision SET rev=rev+1;
            INSERT INTO cloud_dirty VALUES ('{table}:' || {row}.id) ON CONFLICT DO NOTHING;
            END;"
            ))?;
        }
    }
    db.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS cloud_revision(rev INTEGER NOT NULL);
        INSERT INTO cloud_revision SELECT 0 WHERE NOT EXISTS(SELECT 1 FROM cloud_revision);",
    )?;
    Ok(())
}
pub(crate) fn after_restore(tx: &Connection) -> AppResult<()> {
    tx.execute_batch("UPDATE cloud_state SET restored=1,auto=0,rev=rev+1,conflicts='[]'; DELETE FROM cloud_dirty;")?;
    Ok(())
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) struct GitHeadKey {
    pub(crate) vault: Uuid,
    pub(crate) provider: String,
    pub(crate) repo: String,
    pub(crate) branch: String,
    pub(crate) prefix: String,
}
impl GitHeadKey {
    pub(crate) fn from_session(vault: Uuid, cfg: &Config) -> Self {
        Self {
            vault,
            provider: cfg.provider.clone(),
            repo: cfg.repo.clone(),
            branch: cfg.branch.clone(),
            prefix: cfg.prefix.clone(),
        }
    }
}
#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) struct GitHead {
    pub(crate) key: GitHeadKey,
    pub(crate) sha: String,
}

#[derive(Default)]
pub(crate) struct Runtime {
    busy: AtomicBool,
    error: Mutex<Option<String>>,
    preview: Mutex<Option<Plan>>,
    base: Mutex<Option<(String, Rows)>>,
    safe_file: Mutex<Option<(String, std::path::PathBuf)>>,
    git_head: Mutex<Option<GitHead>>,
    last_run: Mutex<Option<Instant>>,
    editing: AtomicBool,
    wake: AtomicBool,
    pub(crate) foreground: AtomicBool,
}
impl Runtime {
    pub(crate) fn cached_git_sha(&self, key: &GitHeadKey) -> Result<Option<String>, String> {
        Ok(self
            .git_head
            .lock()
            .map_err(msg)?
            .as_ref()
            .filter(|h| &h.key == key)
            .map(|h| h.sha.clone()))
    }
    pub(crate) fn set_git_head(&self, head: Option<GitHead>) -> Result<(), String> {
        *self.git_head.lock().map_err(msg)? = head;
        Ok(())
    }
    pub(crate) fn clear_git_head(&self) {
        if let Ok(mut guard) = self.git_head.lock() {
            *guard = None;
        }
    }
}
#[derive(Serialize, Deserialize)]
struct Session {
    config: Config,
    header: Header,
    device: String,
    ledger: Ledger,
}
struct Plan {
    at: Instant,
    token: Uuid,
    session: Session,
    local: Rows,
    base: Option<Rows>,
    secret: Zeroizing<String>,
    key: Key,
    new_space: bool,
}
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    config: Option<Config>,
    auto: bool,
    restored: bool,
    busy: bool,
    last_ok: Option<String>,
    rev: u64,
    pending: usize,
    conflicts: Vec<Conflict>,
    error: Option<String>,
}
fn status(db: &Connection) -> Result<Status, String> {
    let row = db
        .query_row(
            "SELECT config,auto,restored,last_ok,rev+(SELECT rev FROM cloud_revision),conflicts,
        (SELECT count(*) FROM cloud_dirty)+(SELECT count(*) FROM cloud_outbox) FROM cloud_state",
            [],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get::<_, String>(5)?,
                    r.get(6)?,
                ))
            },
        )
        .optional()
        .map_err(msg)?;
    let Some((cfg, auto, restored, last_ok, rev, conflicts, pending)) = row else {
        return Ok(Status::default());
    };
    Ok(Status {
        config: Some(serde_json::from_str(&cfg).map_err(|_| INVALID)?),
        auto,
        restored,
        last_ok,
        rev,
        pending,
        conflicts: serde_json::from_str(&conflicts).map_err(|_| INVALID)?,
        ..Default::default()
    })
}
fn load(db: &Connection) -> Result<Session, String> {
    let text: String = db
        .query_row(
            "SELECT session FROM cloud_state WHERE restored=0",
            [],
            |r| r.get(0),
        )
        .map_err(|_| "请重新配置同步，确认本机和云端的差异")?;
    serde_json::from_str(&text).map_err(|_| INVALID.into())
}
fn credential(device: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new("Dayweave.Sync", device).map_err(|_| CREDENTIAL.into())
}
fn unlock(device: &str) -> Result<(Zeroizing<String>, Key), String> {
    let record = Zeroizing::new(credential(device)?.get_password().map_err(|_| CREDENTIAL)?);
    let (key, token) = record.split_once('\n').ok_or(CREDENTIAL)?;
    Ok((Zeroizing::new(token.to_owned()), crypto::decode(key)?))
}
fn database<T>(
    app: &AppHandle,
    op: impl FnOnce(&mut Database) -> Result<T, String>,
) -> Result<T, String> {
    let state = app.state::<AppState>();
    let mut db = state.database.lock().map_err(|_| "数据库锁不可用")?;
    op(&mut db)
}
fn current(db: &Connection) -> Result<Rows, String> {
    rows::records(&capture(db).map_err(msg)?).map_err(msg)
}
fn persist(
    db: &mut Database,
    session: &Session,
    expected: &Rows,
    queue: Option<(u64, Vec<u8>)>,
    connect: bool,
) -> Result<bool, String> {
    let view = session.ledger.view()?;
    let changed = &view.rows != expected;
    let new = if changed {
        Some(rows::backup(&view.rows).map_err(msg)?)
    } else {
        None
    };
    let tx = db.connection.transaction().map_err(msg)?;
    let old = capture(&tx).map_err(msg)?;
    if &rows::records(&old).map_err(msg)? != expected {
        return Err(STALE.into());
    }
    if connect {
        tx.execute_batch("DELETE FROM cloud_state; DELETE FROM cloud_outbox;")
            .map_err(msg)?;
    }
    if let Some(b) = new {
        rows::apply(&tx, &old, &b).map_err(msg)?;
        if current(&tx)? != view.rows {
            return Err("合并校验失败，本机数据未变更".into());
        }
    }
    tx.execute("INSERT INTO cloud_state(id,session,config,auto,conflicts) VALUES(1,?1,?2,1,?3)
        ON CONFLICT(id) DO UPDATE SET session=excluded.session,conflicts=excluded.conflicts,rev=rev+1",
        params![serde_json::to_string(session).map_err(msg)?,serde_json::to_string(&session.config).map_err(msg)?,serde_json::to_string(&view.conflicts).map_err(msg)?]).map_err(msg)?;
    if let Some((n, bytes)) = queue {
        tx.execute(
            "INSERT INTO cloud_outbox(seq,bytes) VALUES(?1,?2)",
            params![n, bytes],
        )
        .map_err(msg)?;
    }
    tx.execute("DELETE FROM cloud_dirty", []).map_err(msg)?;
    tx.commit().map_err(msg)?;
    Ok(changed)
}
fn ensure_header(store: &dyn Store, session: &Session, key: &Key) -> Result<(), String> {
    let h = wire::header(store)?.ok_or("同步空间已丢失，未创建新空间")?;
    if h.vault != session.header.vault {
        return Err("目标已切换为其他同步空间，请重新配置".into());
    }
    h.verify(key)
}

fn round(app: &AppHandle, manual: bool) -> Result<(), String> {
    let mut session = database(app, |db| load(&db.connection))?;
    let (token, key) = unlock(&session.device)?;
    let config = session.config.clone();
    let local = database(app, |db| current(&db.connection))?;
    let mut b = session.ledger.batch(&session.device, &config.device_name);
    session.ledger.view()?.diff(&local, &mut b);
    if !b.edits.is_empty() {
        let payload = wire::encrypted(&session.header, &key, &b)?;
        let seq = b.seq;
        session.ledger.add(b)?;
        let changed = database(app, |db| {
            persist(db, &session, &local, Some((seq, payload)), false)
        })?;
        if changed {
            let _ = app.emit("workspace-updated", "synced");
        }
    }
    let (expected, revision, queue) = database(app, |db| {
        let mut q = db
            .connection
            .prepare("SELECT seq,bytes FROM cloud_outbox ORDER BY seq")
            .map_err(msg)?;
        let rows = q
            .query_map([], |r| Ok((r.get::<_, u64>(0)?, r.get::<_, Vec<u8>>(1)?)))
            .map_err(msg)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(msg)?;
        Ok((current(&db.connection)?, status(&db.connection)?.rev, rows))
    })?;
    if expected != session.ledger.view()?.rows {
        return Err(STALE.into());
    }
    let rt = app.state::<Runtime>();
    let git_key = config
        .git()
        .then(|| GitHeadKey::from_session(session.header.vault, &config));
    // Fast-path for idle automatic Git pulls: check branch commit SHA with a single
    // API call and skip listing/header reads when unchanged. Manual syncs, uploads,
    // first runs, and post-error retries always run full Remote::connect + verification.
    if !manual && queue.is_empty() {
        if let Some(ref key_info) = git_key {
            if let Some(cached_sha) = rt.cached_git_sha(key_info)? {
                if let Some(remote_sha) = storage::git_branch_sha(&config, &token)? {
                    if remote_sha == cached_sha {
                        database(app, |db| {
                            let status = status(&db.connection)?;
                            if status.rev != revision
                                || status.restored
                                || app.state::<Runtime>().editing.load(Ordering::Acquire)
                            {
                                return Err(STALE.into());
                            }
                            let tx = db.connection.transaction().map_err(msg)?;
                            tx.execute("DELETE FROM cloud_dirty", []).map_err(msg)?;
                            tx.execute("UPDATE cloud_state SET last_ok=?1", [now_rfc3339()])
                                .map_err(msg)?;
                            tx.commit().map_err(msg)?;
                            Ok(())
                        })?;
                        return Ok(());
                    }
                }
            }
        }
    }
    // Persist even when the service is unavailable. All retries use the same
    // authenticated bytes and sequence number until read-back succeeds.
    let store = Remote::connect(&config, &token)?;
    ensure_header(&store, &session, &key)?;
    for (n, data) in &queue {
        let batch = &session.ledger.events[&format!("{}-{n}", session.device)];
        wire::upload(&store, &session.header, batch, data)?;
    }
    let changed = wire::pull(&store, &session.header, &key, &mut session.ledger)?;
    if !queue.is_empty() {
        session.ledger.view()?;
        wire::checkpoint(
            &store,
            &session.header,
            &key,
            &session.ledger,
            &session.device,
        )?;
    }
    let applied = database(app, |db| {
        let status = status(&db.connection)?;
        if status.rev != revision
            || status.restored
            || app.state::<Runtime>().editing.load(Ordering::Acquire)
        {
            return Err(STALE.into());
        }
        let applied = changed && persist(db, &session, &expected, None, false)?;
        let tx = db.connection.transaction().map_err(msg)?;
        tx.execute_batch("DELETE FROM cloud_outbox; DELETE FROM cloud_dirty;")
            .map_err(msg)?;
        tx.execute("UPDATE cloud_state SET last_ok=?1", [now_rfc3339()])
            .map_err(msg)?;
        tx.commit().map_err(msg)?;
        Ok(applied)
    })?;
    if let Some(key_info) = git_key {
        let next_head = if queue.is_empty() {
            store.branch_sha().map(|sha| GitHead {
                key: key_info,
                sha: sha.to_string(),
            })
        } else {
            None
        };
        rt.set_git_head(next_head)?;
    }
    if applied {
        let _ = app.emit("workspace-updated", "synced");
    }
    Ok(())
}

pub(crate) fn time_notice(db: &Connection, task: &str, block: &str) -> AppResult<Option<String>> {
    let text: Option<String> = db
        .query_row(
            "SELECT conflicts FROM cloud_state WHERE conflicts!='[]'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let Some(data) = text else { return Ok(None) };
    let conflicts: Vec<Conflict> = serde_json::from_str(&data)?;
    for c in conflicts {
        let field = if let Some(sid) = block.strip_prefix("subtask:") {
            format!("children.{sid}.schedule")
        } else {
            "schedule".into()
        };
        let key = if block.starts_with("ro:") {
            format!("recurring_rules:{task}")
        } else {
            format!("tasks:{task}")
        };
        let single = c.key == format!("recurring_occurrences:{block}");
        if !single && c.key != key {
            continue;
        }
        if !c
            .fields
            .iter()
            .any(|f| f == &field || f == "record" || (single && f == "occurrence"))
        {
            continue;
        }
        let times = c
            .versions
            .iter()
            .filter_map(|v| {
                let item = if let Some(sid) = block.strip_prefix("subtask:") {
                    &v.value["children"][sid]
                } else {
                    &v.value
                };
                let s = &item["schedule"];
                let rec = &item["occurrence"];
                let n = s["start_min"]
                    .as_i64()
                    .or(s["scheduled_start_min"].as_i64())
                    .or(rec["override_start_min"].as_i64())
                    .or(rec["occurrence"]["startMin"].as_i64())?;
                let day = s["date"]
                    .as_str()
                    .or(s["scheduled_date"].as_str())
                    .unwrap_or("");
                Some(
                    format!("{day} {:02}:{:02}", n / 60, n % 60)
                        .trim()
                        .to_string(),
                )
            })
            .collect::<std::collections::BTreeSet<_>>();
        if times.is_empty() && c.fields.contains(&field) {
            return Ok(Some("时间待确认，请打开今序查看安排".into()));
        }
        if times.len() > 1 || c.fields.contains(&field) {
            return Ok(Some(format!(
                "{}，请打开今序确认安排",
                times.into_iter().collect::<Vec<_>>().join(" 或 ")
            )));
        }
    }
    Ok(None)
}
