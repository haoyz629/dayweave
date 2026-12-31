//! Immutable per-device batches. Edits refer to versions the writer actually saw.
//! Wall-clock timestamps are for display, never for deciding which edit wins.
use super::*;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub type Rows = BTreeMap<String, Value>;
#[derive(Clone, Serialize, Deserialize)]
pub struct Edit {
    pub parents: Vec<String>,
    pub value: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original: Option<Value>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Batch {
    pub version: u32,
    pub device: String,
    pub name: String,
    pub seq: u64,
    pub at: String,
    pub edits: BTreeMap<String, Edit>,
}
impl Batch {
    pub fn id(&self) -> String {
        format!("{}-{}", self.device, self.seq)
    }
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Ledger {
    pub clocks: BTreeMap<String, u64>,
    pub events: BTreeMap<String, Batch>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub id: String,
    pub name: String,
    pub at: String,
    pub value: Value,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub key: String,
    pub versions: Vec<Choice>,
    pub base: Value,
    pub fields: Vec<String>,
}
#[derive(Default)]
pub struct View {
    pub rows: Rows,
    pub conflicts: Vec<Conflict>,
    pub heads: BTreeMap<String, Vec<String>>,
}
impl Ledger {
    pub fn batch(&self, device: &str, name: &str) -> Batch {
        Batch {
            version: 1,
            device: device.into(),
            name: name.into(),
            seq: self.clocks.get(device).copied().unwrap_or(0) + 1,
            at: now_rfc3339(),
            edits: BTreeMap::new(),
        }
    }
    pub fn add(&mut self, b: Batch) -> Result<(), String> {
        if b.version != 1
            || b.seq != self.clocks.get(&b.device).copied().unwrap_or(0) + 1
            || b.edits.values().any(|e| e.parents.contains(&b.id()))
        {
            return Err("同步批次不连续或版本不兼容，请检查云端文件".into());
        }
        self.clocks.insert(b.device.clone(), b.seq);
        self.events.insert(b.id(), b);
        Ok(())
    }
    fn ancestors(&self, key: &str, id: &str) -> BTreeSet<String> {
        let mut seen = BTreeSet::new();
        let mut pending = vec![id.to_owned()];
        while let Some(p) = pending.pop() {
            if seen.insert(p.clone()) {
                pending.extend(self.events[&p].edits[key].parents.iter().cloned());
            }
        }
        seen
    }
    pub fn view(&self) -> Result<View, String> {
        let mut out = View::default();
        let mut retired = BTreeSet::new();
        for (id, b) in &self.events {
            for (k, e) in &b.edits {
                out.heads.entry(k.clone()).or_default().push(id.clone());
                for p in &e.parents {
                    if !self.events.get(p).is_some_and(|b| b.edits.contains_key(k)) {
                        return Err("有尚未下载的前序变更，请稍后重试".into());
                    }
                    retired.insert((k, p));
                }
            }
        }
        for (k, hs) in &mut out.heads {
            hs.retain(|id| !retired.contains(&(k, id)));
            let first = hs.first().ok_or("同步历史异常")?;
            let mut value = self.events[first].edits[k].value.clone();
            // A first-time join may only have a backup as evidence of a cloud
            // deletion. Keep the edit recoverable without resurrecting its ID.
            if hs.len() == 1
                && self.events[first].edits[k].parents.is_empty()
                && self.events[first].edits[k].original.is_some()
            {
                let b = &self.events[first];
                out.conflicts.push(Conflict {
                    key: k.clone(),
                    fields: vec!["record".into()],
                    base: b.edits[k].original.clone().unwrap(),
                    versions: vec![
                        Choice {
                            id: first.clone(),
                            name: b.name.clone(),
                            at: b.at.clone(),
                            value,
                        },
                        Choice {
                            id: "missing-cloud".into(),
                            name: "云端已无此记录".into(),
                            at: String::new(),
                            value: Value::Null,
                        },
                    ],
                });
                value = Value::Null;
            } else if hs.len() > 1 {
                let mut common = self.ancestors(k, first);
                for id in hs.iter().skip(1) {
                    let more = self.ancestors(k, id);
                    common.retain(|p| more.contains(p));
                }
                // Remove non-maximal ancestors. If the common history has two tips,
                // use a conservative merge, never guess from device order.
                let mut tips = common.clone();
                for p in &common {
                    for prev in &self.events[p].edits[k].parents {
                        tips.remove(prev);
                    }
                }
                let origin = if tips.len() == 1 {
                    Some(self.events[tips.first().unwrap()].edits[k].value.clone())
                } else {
                    hs.iter()
                        .find_map(|id| self.events[id].edits[k].original.clone())
                };
                let mut versions = hs
                    .iter()
                    .map(|id| {
                        let b = &self.events[id];
                        Choice {
                            id: id.clone(),
                            name: b.name.clone(),
                            at: b.at.clone(),
                            value: b.edits[k].value.clone(),
                        }
                    })
                    .collect::<Vec<_>>();
                let mut values = versions.iter().map(|c| c.value.clone()).collect::<Vec<_>>();
                let mut fields = vec![];
                value = merge_values(origin.as_ref(), &mut values, "", &mut fields);
                if k.starts_with("tasks:")
                    && std::iter::once(&value)
                        .chain(values.iter())
                        .any(invalid_child_dates)
                {
                    fields = vec!["record".into()];
                    values = versions.iter().map(|v| v.value.clone()).collect();
                    value = origin.clone().unwrap_or_else(|| values[0].clone());
                }
                if !fields.is_empty() {
                    for (v, merged) in versions.iter_mut().zip(values) {
                        v.value = merged;
                    }
                    out.conflicts.push(Conflict {
                        key: k.clone(),
                        versions,
                        base: origin.unwrap_or_default(),
                        fields,
                    });
                }
            }
            if !value.is_null() {
                out.rows.insert(k.clone(), value);
            }
        }
        out.reconcile_links(self);
        Ok(out)
    }
}

fn invalid_child_dates(task: &Value) -> bool {
    let s = &task["schedule"];
    task["children"]
        .as_object()
        .into_iter()
        .flat_map(|m| m.values())
        .filter_map(|c| c["schedule"]["scheduled_date"].as_str())
        .any(|d| {
            s["mode"] != "flex"
                || d < s["date_start"].as_str().unwrap_or("")
                || d > s["date_end"].as_str().unwrap_or("")
        })
}

// Schedules and completion flags are atomic groups. Child maps merge by ID.
fn merge_values(
    base: Option<&Value>,
    values: &mut [Value],
    path: &str,
    fields: &mut Vec<String>,
) -> Value {
    let diff = values
        .iter()
        .filter(|v| Some(*v) != base)
        .collect::<Vec<_>>();
    if diff.is_empty() {
        return values[0].clone();
    }
    if diff.iter().all(|v| *v == diff[0]) {
        let chosen = diff[0].clone();
        values.fill(chosen.clone());
        return chosen;
    }
    // Updating a rule clears uncompleted projections. Preserve the historical
    // instance if another device completed or skipped it in the meantime.
    if path.is_empty()
        && values.iter().any(Value::is_null)
        && base.is_some_and(|v| {
            v["occurrence"]["occurrence"]["done"] == false
                && v["occurrence"]["occurrence"]["skipped"] == false
        })
    {
        let records = diff.iter().filter(|v| !v.is_null()).collect::<Vec<_>>();
        if let Some(record) = records.first() {
            let event = &record["occurrence"]["occurrence"];
            if (event["done"] == true || event["skipped"] == true)
                && records.iter().all(|r| r == record)
            {
                return (***record).clone();
            }
        }
    }
    let can_split = base.is_some_and(Value::is_object)
        && values.iter().all(Value::is_object)
        && (path.is_empty()
            || path == "children"
            || (path.starts_with("children.") && path.matches('.').count() == 1));
    if can_split {
        let orig = base.unwrap();
        let delete_changed = values.iter().any(|v| v["deleted_at"] != orig["deleted_at"]);
        if !delete_changed {
            let names = orig
                .as_object()
                .unwrap()
                .keys()
                .chain(values.iter().flat_map(|v| v.as_object().unwrap().keys()))
                .cloned()
                .collect::<BTreeSet<_>>();
            let mut result = json!({});
            for name in names {
                let mut sub = values.iter().map(|v| v[&name].clone()).collect::<Vec<_>>();
                let part = if path.is_empty() {
                    name.clone()
                } else {
                    format!("{path}.{name}")
                };
                let picked = if name == "updated_at" {
                    let time = sub
                        .iter()
                        .filter_map(Value::as_str)
                        .max()
                        .unwrap_or("")
                        .to_owned();
                    sub.fill(json!(time));
                    json!(time)
                } else {
                    merge_values(Some(&orig[&name]), &mut sub, &part, fields)
                };
                if path != "children" || !picked.is_null() {
                    result[&name] = picked;
                }
                for (v, x) in values.iter_mut().zip(sub) {
                    if path == "children" && x.is_null() {
                        v.as_object_mut().unwrap().remove(&name);
                    } else {
                        v[&name] = x;
                    }
                }
            }
            return result;
        }
    }
    fields.push(if path.is_empty() {
        "record".into()
    } else {
        path.into()
    });
    if values.iter().any(Value::is_null) {
        return Value::Null;
    }
    if let Some(deleted) = values.iter().find(|v| !v["deleted_at"].is_null()) {
        return deleted.clone();
    }
    base.filter(|b| !b.is_null()).unwrap_or(&values[0]).clone()
}

impl View {
    // Concurrent creation with identical names must keep both IDs. Propose a
    // unique name, let the user confirm it, and preserve all existing links.
    fn reconcile_links(&mut self, ledger: &Ledger) {
        let tags = self
            .rows
            .iter()
            .filter_map(|(k, v)| Some((k.strip_prefix("tags:")?.to_owned(), v.clone())))
            .collect::<BTreeMap<_, _>>();
        let groups = self
            .rows
            .keys()
            .filter_map(|k| k.strip_prefix("note_groups:").map(str::to_owned))
            .collect::<BTreeSet<_>>();
        let rules = self
            .rows
            .keys()
            .filter_map(|k| k.strip_prefix("recurring_rules:").map(str::to_owned))
            .collect::<BTreeSet<_>>();
        let orphaned_occurrences = self
            .rows
            .iter()
            .filter_map(|(k, v)| {
                if !k.starts_with("recurring_occurrences:") {
                    return None;
                }
                let rule_id = v["rule_id"].as_str().unwrap_or("");
                (!rules.contains(rule_id)).then(|| k.clone())
            })
            .collect::<Vec<_>>();
        for key in orphaned_occurrences {
            self.rows.remove(&key);
        }
        self.conflicts.retain(|c| {
            let Some(occ_id) = c.key.strip_prefix("recurring_occurrences:") else {
                return true;
            };
            let rule_id = c
                .versions
                .iter()
                .find_map(|v| v.value["rule_id"].as_str())
                .or_else(|| c.base["rule_id"].as_str())
                .or_else(|| occ_id.strip_prefix("ro:").and_then(|rest| rest.rsplit_once(':').map(|(r, _)| r)));
            rule_id.is_some_and(|id| rules.contains(id))
        });
        let mut used = BTreeSet::new();
        for (k, v) in &mut self.rows {
            if v["tag_id"]
                .as_str()
                .is_some_and(|id| !id.is_empty() && !tags.contains_key(id))
            {
                v["tag_id"] = json!("");
            }
            if v["group_id"]
                .as_str()
                .is_some_and(|id| !id.is_empty() && !groups.contains(id))
            {
                v["group_id"] = json!("");
            }
            if !k.starts_with("tags:") {
                continue;
            }
            let before = v.clone();
            if let Some(p) = v["parent_id"].as_str().filter(|id| !id.is_empty()) {
                if let Some(parent) = tags.get(p).filter(|p| p["parent_id"] == "") {
                    v["color"] = parent["color"].clone();
                } else {
                    v["parent_id"] = json!("");
                }
            }
            let name = v["name"].as_str().unwrap_or_default().to_owned();
            if !used.insert(name.to_lowercase()) {
                for n in 2.. {
                    let suffix = format!(" ({n})");
                    let proposed =
                        name.chars().take(24 - suffix.len()).collect::<String>() + &suffix;
                    if used.insert(proposed.to_lowercase()) {
                        v["name"] = json!(proposed);
                        break;
                    }
                }
            }
            if before != *v && !self.conflicts.iter().any(|c| c.key == *k) {
                let id = &self.heads[k][0];
                let b = &ledger.events[id];
                self.conflicts.push(Conflict {
                    key: k.clone(),
                    base: before,
                    fields: vec!["tag_link".into()],
                    versions: vec![Choice {
                        id: id.clone(),
                        name: b.name.clone(),
                        at: b.at.clone(),
                        value: v.clone(),
                    }],
                });
            }
        }
    }

    pub fn diff(&self, now: &Rows, batch: &mut Batch) {
        for k in self.rows.keys().chain(now.keys()).collect::<BTreeSet<_>>() {
            if self.rows.get(k) == now.get(k) {
                continue;
            }
            let parents = if self.conflicts.iter().any(|c| c.key == *k) {
                // An ordinary edit must not silently resolve outstanding choices.
                vec![]
            } else {
                self.heads.get(k).cloned().unwrap_or_default()
            };
            let original = self
                .conflicts
                .iter()
                .find(|c| c.key == *k && !c.base.is_null())
                .map(|c| c.base.clone());
            batch.edits.insert(
                k.clone(),
                Edit {
                    parents,
                    value: now.get(k).cloned().unwrap_or_default(),
                    original,
                },
            );
        }
    }
}

// The common backup is optional. A missing row on first join is not evidence of a deletion.
pub fn initial(view: &View, local: &Rows, base: Option<&Rows>, mode: &str, batch: &mut Batch) {
    let empty = Rows::new();
    let keys = local
        .keys()
        .chain(view.rows.keys())
        .chain(base.unwrap_or(&empty).keys())
        .collect::<BTreeSet<_>>();
    for key in keys {
        let local_row = local.get(key);
        let remote = view.rows.get(key);
        if local_row == remote || mode == "remote" {
            continue;
        }
        let old = base.and_then(|r| r.get(key));
        let mut parents = view.heads.get(key).cloned().unwrap_or_default();
        let mut original = None;
        if mode == "merge" {
            if old.is_some() && local_row == old {
                continue;
            }
            if old.is_none() && local_row.is_none() {
                continue;
            }
            if old.is_none() && key.starts_with("tags:") && pristine_tag(local_row) {
                let id = &key["tags:".len()..];
                if remote.is_some()
                    || !local
                        .values()
                        .any(|v| v["tag_id"] == id || v["parent_id"] == id)
                {
                    continue;
                }
            }
            if remote.is_none() && parents.is_empty() && old.is_some() {
                original = old.cloned();
            }
            if !parents.is_empty()
                && (old.is_none() || remote != old || view.conflicts.iter().any(|c| c.key == *key))
            {
                parents.clear();
                original = old.cloned();
            }
        }
        batch.edits.insert(
            key.clone(),
            Edit {
                parents,
                value: local_row.cloned().unwrap_or_default(),
                original,
            },
        );
    }
}

pub fn pristine_tag(v: Option<&Value>) -> bool {
    let Some(v) = v else { return false };
    [
        ("work", "工作", "blue"),
        ("focus", "专注项目", "indigo"),
        ("study", "学习", "emerald"),
        ("life", "生活健康", "amber"),
        ("urgent", "重要跟进", "rose"),
    ]
    .iter()
    .enumerate()
    .any(|(n, (id, title, c))| {
        v["id"] == *id
            && v["name"] == *title
            && v["color"] == *c
            && v["sort_order"] == n
            && v["parent_id"] == ""
    })
}
