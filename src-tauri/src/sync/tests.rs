use super::*;
use merge::Batch;
use std::cell::RefCell;

const A: &str = "06721589-d996-4c46-a902-f8fa55555555";
const B: &str = "06721589-d996-4c46-a902-f8fa66666666";
const TASK: &str = "tasks:active";
const NOTE: &str = "notes:note-1";

fn fixture() -> Database {
    let db = Database::in_memory().unwrap();
    super::super::tests::populate(&db);
    db.connection.execute_batch("UPDATE tasks SET mode='timeline',done=0,start_min=600,duration=60,date_end=date WHERE id='active';
        UPDATE task_subtasks SET scheduled_date=NULL,scheduled_start_min=NULL,scheduled_duration=NULL;").unwrap();
    db
}
fn changes(l: &Ledger, d: &str, rows: &Rows) -> Batch {
    let mut b = l.batch(d, if d == A { "办公室" } else { "家里" });
    l.view().unwrap().diff(rows, &mut b);
    b
}
fn seeded(rows: &Rows) -> Ledger {
    let mut l = Ledger::default();
    l.add(changes(&l, A, rows)).unwrap();
    l
}
fn session(l: Ledger) -> Session {
    Session {
        config: Config::default(),
        device: A.into(),
        header: serde_json::from_value(json!({"version":1,"vault":A,"wrapped":"","check":""}))
            .unwrap(),
        ledger: l,
    }
}
fn both(rows: &Rows, f: impl Fn(&mut Rows, &mut Rows)) -> Ledger {
    let mut l = seeded(rows);
    let mut left = rows.clone();
    let mut right = rows.clone();
    f(&mut left, &mut right);
    let a = changes(&l, A, &left);
    let b = changes(&l, B, &right);
    let mut reverse = l.clone();
    l.add(a.clone()).unwrap();
    l.add(b.clone()).unwrap();
    reverse.add(b).unwrap();
    reverse.add(a).unwrap();
    assert_eq!(l.view().unwrap().rows, reverse.view().unwrap().rows);
    l
}

#[test]
fn duplicate_tag_names_keep_both_references_and_can_be_confirmed() {
    let base = current(&fixture().connection).unwrap();
    let mut ledger = both(&base, |left, right| {
        for (rows, id, entity) in [(left, "tag-office", TASK), (right, "tag-home", NOTE)] {
            let mut tag = rows["tags:work"].clone();
            tag["name"] = json!("讨论");
            tag["id"] = json!(id);
            rows.insert(format!("tags:{id}"), tag);
            rows.get_mut(entity).unwrap()["tag_id"] = json!(id);
        }
    });
    let view = ledger.view().unwrap();
    assert_eq!(view.rows[TASK]["tag_id"], "tag-office");
    assert_eq!(view.rows[NOTE]["tag_id"], "tag-home");
    assert_ne!(
        view.rows["tags:tag-home"]["name"],
        view.rows["tags:tag-office"]["name"]
    );
    rows::backup(&view.rows).unwrap();
    let key = &view.conflicts[0].key;
    let mut confirm = ledger.batch(A, "办公室");
    confirm.edits.insert(
        key.clone(),
        merge::Edit {
            parents: view.heads[key].clone(),
            value: view.rows[key].clone(),
            original: None,
        },
    );
    ledger.add(confirm).unwrap();
    assert!(ledger.view().unwrap().conflicts.is_empty());
}

#[test]
fn first_sync_does_not_revive_a_removed_task() {
    let base = current(&fixture().connection).unwrap();
    let mut local = base.clone();
    let mut cloud = base.clone();
    cloud.remove(TASK);
    let mut ledger = seeded(&cloud);
    let mut b = ledger.batch(B, "家");
    merge::initial(
        &ledger.view().unwrap(),
        &local,
        Some(&base),
        "merge",
        &mut b,
    );
    assert!(b.edits.is_empty());
    local.get_mut(TASK).unwrap()["note"] = json!("离线补充");
    merge::initial(
        &ledger.view().unwrap(),
        &local,
        Some(&base),
        "merge",
        &mut b,
    );
    ledger.add(b).unwrap();
    let v = ledger.view().unwrap();
    assert!(!v.rows.contains_key(TASK));
    assert_eq!(v.conflicts[0].versions.len(), 2);
    assert_eq!(v.conflicts[0].versions[0].value["note"], "离线补充");
    let mut resolution = ledger.batch(A, "办公室");
    resolution.edits.insert(
        TASK.into(),
        merge::Edit {
            parents: v.heads[TASK].clone(),
            value: Json::Null,
            original: None,
        },
    );
    ledger.add(resolution).unwrap();
    assert!(ledger.view().unwrap().conflicts.is_empty());
}

#[test]
fn common_backup_preserves_ids_first_merge_and_distinct_edits() {
    let db = fixture();
    let original = current(&db.connection).unwrap();
    let mut cloud = original.clone();
    cloud.get_mut(TASK).unwrap()["schedule"]["start_min"] = json!(660);
    let mut house = original.clone();
    house.get_mut(TASK).unwrap()["note"] = json!("会议室 302");
    let mut l = seeded(&cloud);
    let view = l.view().unwrap();
    let mut b = l.batch(B, "家");
    merge::initial(&view, &cloud, None, "merge", &mut b);
    assert!(b.edits.is_empty());
    merge::initial(&view, &house, Some(&original), "merge", &mut b);
    assert_eq!(b.edits.len(), 1);
    l.add(b).unwrap();
    let v = l.view().unwrap();
    assert!(v.conflicts.is_empty());
    assert_eq!(v.rows.len(), original.len());
    assert_eq!(v.rows[TASK]["note"], "会议室 302");
    assert_eq!(v.rows[TASK]["schedule"]["start_min"], 660);
    assert_eq!(
        rows::records(&rows::backup(&v.rows).unwrap()).unwrap(),
        v.rows
    );
}

#[test]
fn concurrent_time_notifies_once_and_choice_propagates() {
    let mut db = fixture();
    let orig = current(&db.connection).unwrap();
    let mut l = both(&orig, |a, b| {
        a.get_mut(TASK).unwrap()["schedule"]["start_min"] = json!(660);
        b.get_mut(TASK).unwrap()["schedule"]["start_min"] = json!(840);
        b.get_mut(TASK).unwrap()["note"] = json!("保留");
    });
    let view = l.view().unwrap();
    assert_eq!(view.conflicts.len(), 1);
    assert_eq!(view.rows[TASK]["schedule"]["start_min"], 600);
    persist(&mut db, &session(l.clone()), &orig, None, true).unwrap();
    let due = |db: &mut Database, hhmm: &str| {
        db.claim_due_task_block_notifications_at(
            5,
            chrono::DateTime::parse_from_rfc3339(&format!("2026-08-10T{hhmm}:00+08:00")).unwrap(),
        )
        .unwrap()
    };
    let r = due(&mut db, "09:55");
    assert_eq!(r.len(), 1);
    let message = r[0].sync_notice.as_ref().unwrap();
    assert!(message.contains("11:00") && message.contains("14:00"));
    assert!(due(&mut db, "09:55").is_empty());
    assert!(due(&mut db, "10:55").is_empty());
    let mut resolution = l.batch(A, "办公室");
    resolution.edits.insert(
        TASK.into(),
        merge::Edit {
            parents: view.heads[TASK].clone(),
            value: view.conflicts[0].versions[0].value.clone(),
            original: None,
        },
    );
    l.add(resolution).unwrap();
    assert!(l.view().unwrap().conflicts.is_empty());
    persist(&mut db, &session(l), &view.rows, None, false).unwrap();
    assert_eq!(current(&db.connection).unwrap()[TASK]["note"], "保留");
    let r = due(&mut db, "10:55");
    assert_eq!(r.len(), 1);
    assert!(r[0].sync_notice.is_none());
}
#[test]
fn independent_subtasks_and_note_conflict_and_tombstone() {
    let orig = current(&fixture().connection).unwrap();
    let l = both(&orig, |a, b| {
        a.get_mut(TASK).unwrap()["children"]["a"]["text"] = json!("left");
        b.get_mut(TASK).unwrap()["children"]["b"]["text"] = json!("right");
        a.get_mut(NOTE).unwrap()["content"] = json!("draft A");
        b.get_mut(NOTE).unwrap()["content"] = json!("draft B");
        a.remove("tasks:trashed");
        b.get_mut("tasks:trashed").unwrap()["note"] = json!("offline");
    });
    let v = l.view().unwrap();
    assert_eq!(v.conflicts.len(), 2);
    assert_eq!(v.rows[TASK]["children"]["a"]["text"], "left");
    assert_eq!(v.rows[TASK]["children"]["b"]["text"], "right");
    assert_eq!(v.rows[NOTE], orig[NOTE]);
    assert!(!v.rows.contains_key("tasks:trashed"));
    assert!(v.heads.contains_key("tasks:trashed"));
    rows::backup(&v.rows).unwrap();
}

#[test]
fn note_update_keeps_pending_reminders_and_preserves_completed_occurrence() {
    let mut a = fixture();
    let mut b = fixture();
    let event = "recurring_occurrences:ro:rule:2026-08-10";
    let mut base = current(&a.connection).unwrap();
    base.get_mut(event).unwrap()["occurrence"]["occurrence"]["done"] = json!(false);
    let l = both(&base, |work, home| {
        work.get_mut("recurring_rules:rule").unwrap()["schedule"]["start_min"] = json!(900);
        work.remove(event);
        home.get_mut(event).unwrap()["occurrence"]["occurrence"]["done"] = json!(true);
        home.get_mut(TASK).unwrap()["note"] = json!("302");
    });
    for db in [&mut a, &mut b] {
        db.connection.execute("INSERT INTO task_reminder_snoozes(id,reminder_key,payload,fire_at) VALUES ('1','k',?1,'later')",
            [json!({"task_id":"active"}).to_string()]).unwrap();
        let old = current(&db.connection).unwrap();
        persist(db, &session(l.clone()), &old, None, true).unwrap();
        let new = current(&db.connection).unwrap();
        assert_eq!(new[event]["occurrence"]["occurrence"]["done"], true);
        assert_eq!(new["recurring_rules:rule"]["schedule"]["start_min"], 900);
        assert_eq!(new[TASK]["note"], "302");
        assert_eq!(
            db.connection
                .query_row("SELECT count(*) FROM task_reminder_snoozes", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert!(status(&db.connection).unwrap().conflicts.is_empty());
        assert!(!persist(db, &session(l.clone()), &new, None, false).unwrap());
    }
    assert_eq!(
        current(&a.connection).unwrap(),
        current(&b.connection).unwrap()
    );
}

#[test]
fn atomic_apply_rejects_stale_inputs_and_restore_pauses_sync() {
    let mut db = fixture();
    let orig = current(&db.connection).unwrap();
    let mut l = seeded(&orig);
    persist(&mut db, &session(l.clone()), &orig, None, true).unwrap();
    let mut next = orig.clone();
    next.get_mut(NOTE).unwrap()["title"] = json!("changed");
    l.add(changes(&l, B, &next)).unwrap();
    db.connection
        .execute_batch("UPDATE notes SET content='updated' WHERE id='note-1'")
        .unwrap();
    assert!(persist(&mut db, &session(l), &orig, None, false).is_err());
    assert_eq!(current(&db.connection).unwrap()[NOTE]["content"], "updated");
    assert_eq!(status(&db.connection).unwrap().pending, 1);
    after_restore(&db.connection).unwrap();
    let s = status(&db.connection).unwrap();
    assert!(s.restored && !s.auto && load(&db.connection).is_err());
}
#[derive(Default)]
struct Memory(RefCell<BTreeMap<String, Vec<u8>>>);
impl Store for Memory {
    fn list(&self, p: &str) -> Result<Vec<String>, String> {
        Ok(self
            .0
            .borrow()
            .keys()
            .filter_map(|k| {
                k.strip_prefix(&format!("{p}/"))?
                    .split('/')
                    .next()
                    .map(String::from)
            })
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect())
    }
    fn get(&self, p: &str) -> Result<Option<Vec<u8>>, String> {
        Ok(self.0.borrow().get(p).cloned())
    }
    fn create(&self, p: &str, b: &[u8]) -> Result<(), String> {
        assert!(self.0.borrow_mut().insert(p.into(), b.into()).is_none());
        Ok(())
    }
    fn ensure(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
}

#[test]
fn fresh_device_loads_verified_checkpoint_and_later_edits() {
    let (h, k) = Header::create("fixture-passphrase").unwrap();
    let store = Memory::default();
    let mut ledger = Ledger::default();
    let mut rows = Rows::new();
    for i in 1..=129 {
        rows.insert(NOTE.into(), json!({"content":i}));
        let b = changes(&ledger, A, &rows);
        wire::upload(&store, &h, &b, &wire::encrypted(&h, &k, &b).unwrap()).unwrap();
        ledger.add(b).unwrap();
        wire::checkpoint(&store, &h, &k, &ledger, A).unwrap();
    }
    let mut fresh = Ledger::default();
    assert!(wire::pull(&store, &h, &k, &mut fresh).unwrap());
    assert_eq!(fresh.view().unwrap().rows, rows);
    store
        .0
        .borrow_mut()
        .iter_mut()
        .find(|(n, _)| n.ends_with(".snapshot"))
        .unwrap()
        .1[15] ^= 1;
    assert!(wire::pull(&store, &h, &k, &mut Ledger::default()).is_err());
}

#[test]
fn encrypted_transport_two_devices_retry_tamper_and_recovery() {
    let (h, k) = Header::create("fixture-passphrase").unwrap();
    assert!(h.unlock("wrong", false).is_err());
    let k2 = h.unlock(&crypto::encode(&k), true).unwrap();
    let s = Memory::default();
    let mut rows = current(&fixture().connection).unwrap();
    rows.get_mut(NOTE).unwrap()["content"] = json!("机密".repeat(90000));
    let send = |b: &Batch| {
        let packet = wire::encrypted(&h, &k, b).unwrap();
        wire::upload(&s, &h, b, &packet).unwrap();
        wire::upload(&s, &h, b, &packet).unwrap();
    };
    send(&changes(&Ledger::default(), A, &rows));
    wire::publish_header(&s, &h).unwrap();
    let mut house = Ledger::default();
    assert!(wire::pull(&s, &h, &k2, &mut house).unwrap());
    assert!(!wire::pull(&s, &h, &k2, &mut house).unwrap());
    assert_eq!(house.view().unwrap().rows, rows);
    let mut office = house.clone();
    rows.get_mut(TASK).unwrap()["note"] = json!("机密");
    send(&changes(&house, B, &rows));
    wire::pull(&s, &h, &k, &mut office).unwrap();
    assert_eq!(office.view().unwrap().rows, rows);
    let mut files = s.0.borrow_mut();
    for (name, bytes) in files.iter_mut() {
        assert!(!String::from_utf8_lossy(bytes).contains("机密"));
        if name.ends_with(".dw") && name.contains(B) {
            bytes[20] ^= 1;
        }
    }
    drop(files);
    assert!(wire::pull(&s, &h, &k2, &mut house).is_err());
}

#[test]
fn cadence_matches_provider_profiles() {
    assert_eq!(
        cadence("webdav"),
        Cadence {
            delay: 4,
            max: 30,
            interval: 30,
            gap: 5,
        }
    );
    assert_eq!(
        cadence("s3"),
        Cadence {
            delay: 4,
            max: 30,
            interval: 30,
            gap: 5,
        }
    );
    assert_eq!(
        cadence("github"),
        Cadence {
            delay: 20,
            max: 90,
            interval: 45,
            gap: 10,
        }
    );
    assert_eq!(
        cadence("gitee"),
        Cadence {
            delay: 20,
            max: 90,
            interval: 60,
            gap: 10,
        }
    );
}

#[test]
fn runtime_git_head_cache_matches_only_same_space_and_clears() {
    let rt = Runtime::default();
    let vault_a = Uuid::parse_str(A).unwrap();
    let vault_b = Uuid::parse_str(B).unwrap();
    let cfg = Config {
        provider: "github".into(),
        repo: "demo/dayweave".into(),
        branch: "main".into(),
        prefix: "sync".into(),
        device_name: "Office".into(),
        ..Default::default()
    };
    let key = GitHeadKey::from_session(vault_a, &cfg);
    assert_eq!(rt.cached_git_sha(&key).unwrap(), None);

    rt.set_git_head(Some(GitHead {
        key: key.clone(),
        sha: "sha-1".into(),
    }))
    .unwrap();
    assert_eq!(rt.cached_git_sha(&key).unwrap().as_deref(), Some("sha-1"));

    // Different vault, provider, repo, branch, or prefix must never hit cache.
    assert_eq!(
        rt.cached_git_sha(&GitHeadKey::from_session(vault_b, &cfg))
            .unwrap(),
        None
    );
    let mut diff_provider = cfg.clone();
    diff_provider.provider = "gitee".into();
    assert_eq!(
        rt.cached_git_sha(&GitHeadKey::from_session(vault_a, &diff_provider))
            .unwrap(),
        None
    );
    let mut diff_repo = cfg.clone();
    diff_repo.repo = "demo/other".into();
    assert_eq!(
        rt.cached_git_sha(&GitHeadKey::from_session(vault_a, &diff_repo))
            .unwrap(),
        None
    );
    let mut diff_branch = cfg.clone();
    diff_branch.branch = "backup".into();
    assert_eq!(
        rt.cached_git_sha(&GitHeadKey::from_session(vault_a, &diff_branch))
            .unwrap(),
        None
    );
    let mut diff_prefix = cfg.clone();
    diff_prefix.prefix = "other".into();
    assert_eq!(
        rt.cached_git_sha(&GitHeadKey::from_session(vault_a, &diff_prefix))
            .unwrap(),
        None
    );

    rt.clear_git_head();
    assert_eq!(rt.cached_git_sha(&key).unwrap(), None);
}

#[test]
fn deleting_recurring_rule_concurrently_with_occurrence_completion_converges_cleanly() {
    let mut a = fixture();
    let mut b = fixture();
    let rule = "recurring_rules:rule";
    let event = "recurring_occurrences:ro:rule:2026-08-10";
    let mut base = current(&a.connection).unwrap();
    base.get_mut(event).unwrap()["occurrence"]["occurrence"]["done"] = json!(false);
    let l = both(&base, |work, home| {
        work.remove(rule);
        work.remove(event);
        home.get_mut(event).unwrap()["occurrence"]["occurrence"]["done"] = json!(true);
    });
    for db in [&mut a, &mut b] {
        let old = current(&db.connection).unwrap();
        persist(db, &session(l.clone()), &old, None, true).unwrap();
        let new = current(&db.connection).unwrap();
        assert!(!new.contains_key(rule));
        assert!(!new.contains_key(event));
        assert!(status(&db.connection).unwrap().conflicts.is_empty());
        assert!(!persist(db, &session(l.clone()), &new, None, false).unwrap());
    }
    assert_eq!(
        current(&a.connection).unwrap(),
        current(&b.connection).unwrap()
    );
}
