use argon2::Argon2;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use ring::{
    aead::{self, Aad, LessSafeKey, Nonce, UnboundKey},
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub type Key = Zeroizing<[u8; 32]>;
const INVALID: &str = "无法解锁同步空间，请检查同步密码、恢复密钥或文件完整性";
fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut b = [0; N];
    SystemRandom::new()
        .fill(&mut b)
        .map_err(|_| "无法生成安全随机数")?;
    Ok(b)
}
fn derive(pass: &str, salt: &str) -> Result<Key, String> {
    let mut key = Key::default();
    Argon2::default()
        .hash_password_into(pass.as_bytes(), salt.as_bytes(), key.as_mut())
        .map_err(|_| INVALID)?;
    Ok(key)
}
fn aead(key: &Key) -> Result<LessSafeKey, String> {
    Ok(LessSafeKey::new(
        UnboundKey::new(&aead::AES_256_GCM, key.as_ref()).map_err(|_| INVALID)?,
    ))
}
pub fn seal(key: &Key, context: &str, data: &[u8]) -> Result<Vec<u8>, String> {
    let n = random::<12>()?;
    let mut data = data.to_vec();
    aead(key)?
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(n),
            Aad::from(context.as_bytes()),
            &mut data,
        )
        .map_err(|_| INVALID)?;
    let mut result = n.to_vec();
    result.extend(data);
    Ok(result)
}
pub fn open(key: &Key, context: &str, data: &[u8]) -> Result<Vec<u8>, String> {
    let n = data.get(..12).ok_or(INVALID)?;
    let mut b = data[12..].to_vec();
    let plain = aead(key)?
        .open_in_place(
            Nonce::try_assume_unique_for_key(n).map_err(|_| INVALID)?,
            Aad::from(context.as_bytes()),
            &mut b,
        )
        .map_err(|_| INVALID)?;
    Ok(plain.to_vec())
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Header {
    pub vault: uuid::Uuid,
    version: u32,
    wrapped: String,
    check: String,
}
pub fn encode(k: &Key) -> String {
    B64.encode(k.as_ref())
}
pub fn decode(s: &str) -> Result<Key, String> {
    Ok(Zeroizing::new(
        B64.decode(s)
            .map_err(|_| INVALID)?
            .try_into()
            .map_err(|_| INVALID)?,
    ))
}
impl Header {
    pub fn create(pass: &str) -> Result<(Self, Key), String> {
        if pass.trim().chars().count() < 10 {
            return Err("请设置至少 10 个字符的同步密码".into());
        }
        let vault = uuid::Uuid::new_v4();
        let salt = vault.to_string();
        let key = Zeroizing::new(random::<32>()?);
        let wrapped = B64.encode(seal(&derive(pass, &salt)?, &salt, key.as_ref())?);
        let check = B64.encode(seal(
            &key,
            &format!("dayweave-v1/{salt}/{wrapped}"),
            b"dayweave",
        )?);
        Ok((
            Self {
                vault,
                version: 1,
                wrapped,
                check,
            },
            key,
        ))
    }
    pub fn verify(&self, key: &Key) -> Result<(), String> {
        if self.version != 1 {
            return Err("同步格式需要更新版本的今序".into());
        }
        open(
            key,
            &format!("dayweave-v1/{}/{}", self.vault, self.wrapped),
            &B64.decode(&self.check).map_err(|_| INVALID)?,
        )?;
        Ok(())
    }
    pub fn unlock(&self, pass: &str, recovery: bool) -> Result<Key, String> {
        let salt = self.vault.to_string();
        let key = if recovery {
            decode(pass.trim())?
        } else {
            Zeroizing::new(
                open(
                    &derive(pass, &salt)?,
                    &salt,
                    &B64.decode(&self.wrapped).map_err(|_| INVALID)?,
                )?
                .try_into()
                .map_err(|_| INVALID)?,
            )
        };
        self.verify(&key)?;
        Ok(key)
    }
}
