use super::{
    crypto::{self, Header, Key},
    merge::{Batch, Ledger},
    storage::Store,
};
use serde_json::{from_slice, to_vec};
use std::io::{Read, Write};
use uuid::Uuid;
pub const HEADER: &str = "workspace.json";
const LIMIT: usize = 448 * 1024;
const SEG: u64 = 128;
const BROKEN: &str = "云端文件不完整或已被替换，同步已停止";
const EXISTS: &str = "同名批次已存在且内容不同，请检查设备标识或重新接入";
pub fn header(store: &dyn Store) -> Result<Option<Header>, String> {
    store
        .get(HEADER)?
        .map(|b| from_slice(&b).map_err(|_| BROKEN.into()))
        .transpose()
}
fn path(h: &Header, d: &str, n: u64) -> String {
    format!("{}/{}-{:08}/{n:016}.dw", h.vault, d, (n - 1) / SEG)
}
fn put(s: &dyn Store, name: &str, b: &[u8]) -> Result<(), String> {
    if let Some(existing) = s.get(name)? {
        return if existing == b {
            Ok(())
        } else {
            Err(EXISTS.into())
        };
    }
    s.create(name, b)?;
    if s.get(name)?.as_deref() != Some(b) {
        return Err(BROKEN.into());
    }
    Ok(())
}
pub fn encrypted(h: &Header, key: &Key, b: &Batch) -> Result<Vec<u8>, String> {
    let bytes = to_vec(b).map_err(|_| BROKEN)?;
    if bytes.len() > 128 * 1024 * 1024 {
        return Err("单批数据超过 128 MB，请减少本次同步内容".into());
    }
    crypto::seal(key, &path(h, &b.device, b.seq), &bytes)
}
pub fn upload(s: &dyn Store, h: &Header, b: &Batch, bytes: &[u8]) -> Result<(), String> {
    let p = path(h, &b.device, b.seq);
    let dir = p.rsplit_once('/').unwrap().0;
    if (b.seq - 1) % SEG == 0 {
        s.ensure(dir)?;
    }
    upload_bytes(s, &p, bytes)
}
fn upload_bytes(s: &dyn Store, p: &str, bytes: &[u8]) -> Result<(), String> {
    if bytes.len() <= LIMIT {
        return put(s, p, bytes);
    }
    // The final manifest is published only after every encrypted part is readable.
    s.ensure(&format!("{p}-parts"))?;
    for (i, chunk) in bytes.chunks(LIMIT).enumerate() {
        put(s, &format!("{p}-parts/{i}"), chunk)?;
    }
    put(s, p, format!("DW-PARTS:{}", bytes.len()).as_bytes())
}
fn download(s: &dyn Store, p: &str) -> Result<Vec<u8>, String> {
    let mut b = s.get(p)?.ok_or(BROKEN)?;
    if let Some(info) = b.strip_prefix(b"DW-PARTS:") {
        let n = std::str::from_utf8(info)
            .ok()
            .and_then(|x| x.parse::<usize>().ok())
            .filter(|n| *n > LIMIT && *n <= 129 * 1024 * 1024)
            .ok_or(BROKEN)?;
        b.clear();
        for i in 0..n.div_ceil(LIMIT) {
            let chunk = s.get(&format!("{p}-parts/{i}"))?.ok_or(BROKEN)?;
            if chunk.len() > LIMIT {
                return Err(BROKEN.into());
            }
            b.extend(chunk);
        }
        if b.len() != n {
            return Err(BROKEN.into());
        }
    }
    Ok(b)
}
pub fn publish_header(s: &dyn Store, h: &Header) -> Result<(), String> {
    s.ensure("")?;
    put(s, HEADER, &to_vec(h).map_err(|_| BROKEN)?)
}
// A snapshot is a verified acceleration of replay, never a replacement for
// history. Include ancestry so offline edits can still be merged after joining.
const MAX_SNAPSHOT: u64 = 256 * 1024 * 1024;
pub fn checkpoint(
    s: &dyn Store,
    h: &Header,
    key: &Key,
    ledger: &Ledger,
    device: &str,
) -> Result<(), String> {
    if ledger.clocks.get(device).is_none_or(|seq| seq % SEG != 0) {
        return Ok(());
    }
    let data = to_vec(ledger).map_err(|_| BROKEN)?;
    if data.len() as u64 > MAX_SNAPSHOT {
        return Ok(());
    }
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    encoder.write_all(&data).map_err(|_| BROKEN)?;
    let packed = encoder.finish().map_err(|_| BROKEN)?;
    if packed.len() > 128 * 1024 * 1024 {
        return Ok(());
    }
    let p = format!(
        "{}/{:016}-{}.snapshot",
        h.vault,
        ledger.events.len(),
        Uuid::new_v4()
    );
    upload_bytes(s, &p, &crypto::seal(key, &p, &packed)?)
}
fn read_checkpoint(s: &dyn Store, h: &Header, key: &Key, name: &str) -> Result<Ledger, String> {
    let p = format!("{}/{name}", h.vault);
    let data = crypto::open(key, &p, &download(s, &p)?)?;
    let mut bytes = vec![];
    flate2::read::GzDecoder::new(&data[..])
        .take(MAX_SNAPSHOT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| BROKEN)?;
    if bytes.len() as u64 > MAX_SNAPSHOT {
        return Err(BROKEN.into());
    }
    let ledger: Ledger = from_slice(&bytes).map_err(|_| BROKEN)?;
    if ledger
        .clocks
        .values()
        .try_fold(0u64, |a, n| a.checked_add(*n))
        != Some(ledger.events.len() as u64)
        || ledger.events.iter().any(|(id, b)| {
            b.version != 1
                || b.id() != *id
                || b.seq == 0
                || ledger.clocks.get(&b.device).is_none_or(|n| *n < b.seq)
        })
        || !name.starts_with(&format!("{:016}-", ledger.events.len()))
    {
        return Err(BROKEN.into());
    }
    ledger.view()?;
    Ok(ledger)
}
pub fn pull(s: &dyn Store, h: &Header, key: &Key, ledger: &mut Ledger) -> Result<bool, String> {
    let mut dirs = std::collections::BTreeMap::<String, u64>::new();
    let mut snapshot = None::<String>;
    for item in s.list(&h.vault.to_string())? {
        if item == h.vault.to_string() || item.is_empty() {
            continue;
        }
        if item.ends_with(".snapshot") {
            snapshot = Some(item.max(snapshot.unwrap_or_default()));
            continue;
        }
        let Some((dev, seg)) = item.rsplit_once('-') else {
            continue;
        };
        if Uuid::parse_str(dev).is_err() {
            continue;
        }
        let seg = seg.parse::<u64>().map_err(|_| BROKEN)?;
        if seg > 1_000_000 {
            return Err(BROKEN.into());
        }
        dirs.entry(dev.to_string())
            .and_modify(|v| *v = (*v).max(seg))
            .or_insert(seg);
    }
    let mut changed = false;
    if ledger.events.is_empty() {
        if let Some(name) = snapshot {
            *ledger = read_checkpoint(s, h, key, &name)?;
            changed = true;
        }
    }
    if dirs.is_empty() || ledger.clocks.keys().any(|d| !dirs.contains_key(d)) {
        return Err(BROKEN.into());
    }
    for (dev, last) in dirs {
        let before = ledger.clocks.get(&dev).copied().unwrap_or(0);
        let start = before.saturating_sub(1) / SEG;
        if start > last {
            return Err(BROKEN.into());
        }
        for seg in start..=last {
            let dir = format!("{}/{}-{seg:08}", h.vault, dev);
            let mut numbers = s
                .list(&dir)?
                .iter()
                .filter_map(|f| f.strip_suffix(".dw").and_then(|n| n.parse::<u64>().ok()))
                .collect::<Vec<_>>();
            numbers.sort_unstable();
            if numbers.len() > SEG as usize || (seg < last && numbers.len() != SEG as usize) {
                return Err(BROKEN.into());
            }
            for (i, n) in numbers.iter().copied().enumerate() {
                if n != seg * SEG + i as u64 + 1 {
                    return Err(BROKEN.into());
                }
                if n <= before {
                    continue;
                }
                let p = path(h, &dev, n);
                let b: Batch =
                    from_slice(&crypto::open(key, &p, &download(s, &p)?)?).map_err(|_| BROKEN)?;
                if b.device != dev || b.seq != n {
                    return Err(BROKEN.into());
                }
                ledger.add(b)?;
                changed = true;
            }
            if seg * SEG + (numbers.len() as u64) < before {
                return Err(BROKEN.into());
            }
        }
    }
    if ledger.events.is_empty() {
        return Err(BROKEN.into());
    }
    Ok(changed)
}
