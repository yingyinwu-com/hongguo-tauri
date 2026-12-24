// SPDX-License-Identifier: GPL-3.0-only
//! 红果短剧 Android V5 播放签名纯 Rust 实现（`x-medusa` / `x-helios` / `x-khronos`）。
//!
//! 移植自 N3urda/hongguoTV（Signer.kt / AesV3.kt / V5Constants.kt，commit 18c37c2 / b993185）
//! 与 jackotom/hongguo-drama（src/native/playback-v5.js），原算法源自 drpys 22261ad（GPL-3.0）。
//! 仅包含公开协议常量，不包含任何抓包会话、SDK 二进制或账号凭证。

use base64::{engine::general_purpose::{STANDARD as BASE64, URL_SAFE_NO_PAD}, Engine as _};
use rand::RngCore;
use std::sync::OnceLock;

use crate::app_search::{md5_bytes, now_ms, python_url_encode, sm3, DeviceProfile};

pub(crate) const DEFAULT_FIELD21: i64 = 369;
const V5_LICENSE: &str = "646637794";
const V5_MAGIC_HEX: &str = "2d4b4fca49750d433fb5ae2c226dcc56";
const V5_SIGN_KEY_HEX: &str = "b23c2a470a20d105dc3f8c4438f8272ed46d6c89ffdcdedd5108698d26e9489d";
const V5_SBOX_HEX: &str = concat!(
    "53290fe9e51f316f90f74a7e034d367784ab49237cd0135cdc632c322fd3be0e2624a417ecd9151a7ff64f60730a87f9445ec6ada2f865d22b696c4188f24c0d",
    "f37b75510b939f6bc2fe6883e68bc8c722181ba0bdb08c9871b50c9a16b46eea8eed20ba4b8a14e0fcf1468dbbef05a93e5a9d7dcf06898635c1fd99f5de287a",
    "80c594daaab19b6279fbd75070cb52eb2555c456e39e7839853874e2f0013ac0b64742d8ca10e4b79c955de8b843ce4ed464a6a72ed508091c92e7b3eedd1e1d",
    "d12afac321618fa3d65f9167c982f43d66a53c6a1997585b346dbf9672ff37cdbc073b2dae11453304df00815476b2a13fccdb30b957a8acafe1274002485912",
    "38922563e36406d37a24100b7902a028044e218453c2a399199c9d13dc40c55ba67e502273850ebdc1a2e2188b8f2d9e3cb909b8c46a2a9f4a6dd93007eafa65",
    "b7b3a881aa908cc74f0ad76bbbb58617c37012ca05a469fd44e62eecf1e4272ce860c0ae5eadf99b20d8f0234174006f3f110d7657d01645d4eff8f71471cbfe",
    "1cb2f52648727bf3c9de55153e031b4d61757db63dbf7782eeafe9018a8891362fb14759ac32bab03b349aeb5a377c5156be4c8dfbe13a684bda39cf836697c8",
    "94545fe0f2491acea9fc6252f4ff1e0fe72bd2df6e67a7f635e5bcc6d1a5dd951d89960887a18eb40c785cdb1f80ed42299333ab98cdd67f316cd54346585dcc",
    "d759fb722789b08807cc0fda293f7e5e1819bb0353517020b31d3d00374952bea2c421e862040a9ec892a05b266b7a0d0cc316f483b81af39715657ffe32ad8d",
    "e0c13077646035236ee5363e5f900e9a7cf850a81cd9960b6df73317226f99eaa6fff15cec34acb98246639b918ab2851466a7cdfc4ad1b52c2ae95a58d3734e",
    "47ddd5b7560193f644ef9c408b7dee39b4d6aabf4de761e3252d4c7ba3843187745d55e6a5db05d42b45caed43c0c5d0b64bfa9d94a4a9d8f2f0e1a108dcfd28",
    "8fd2bc1fc7bd675412138169cb09249875ba3b68cfb11180afae104fc9789571c6dfce02413886796ae21e3c488cc21b9f423a066c2eabf98e2fdeeb5776e4f5",
    "d09a515ba58cbbab3e37b09fd4f6d9244df80512e84cd7956be301cf64f1429d58577cc241f3a2c655144f81aaf95a4e108da894b38970561ae9002619fbbac9",
    "1fa922ed202bfc62cb08e0de2a7f3631435f8b47c8a3c563b4db4071ce74c46da6fa696a9e282d1e825d663b93bfd56c48dce1884bb10fccea063929f746443f",
    "d830a4232e53da21a1f2d1bdfebc3a02c10a1b8ad31d04fd616590d272ac737e98eb33af60528716bee78ec0ee8699031177277d9cff32542c67caf5f4459168",
    "1335ae0e178f3409a7803db83892dde5b9b7f0c750e24aef077badd678a09b850b84ec1597e4963cb5e675df1c0d6fb618496ecd76c35c798325590c2fb27a5e"
);

const V5_HASH_TABLE: [u32; 64] = [
    0xebb64faf, 0x07aadcc2, 0xcf3187bf, 0xe01138ff, 0x6d0bfcff, 0x5a30a3be, 0xb41ad638, 0x34180eb8,
    0xf233eb6f, 0xb1a584cc, 0xccc30dc7, 0x47d1db51, 0xd55653de, 0x70a84fa1, 0x57473c12, 0xf76f0288,
    0x2c077f0a, 0xda0dcad0, 0xfbb86f6c, 0xfdc4cf00, 0x688a020d, 0xe676c6a6, 0x8cd6338b, 0x1a3c8d0e,
    0xcce8b06b, 0x6ad0ed0b, 0xa0522717, 0xdc71ac83, 0x2285db71, 0xd5b4dda6, 0x736f8650, 0x6560306c,
    0x617ce2a6, 0xe423417e, 0x0a40e143, 0x544e4032, 0x88dffb2a, 0x716c1ae0, 0x4c467a88, 0x05b23bb3,
    0xe1d0b866, 0xbaa3dcb8, 0xae3374d3, 0xc3381a50, 0x1702f75b, 0xfe6da368, 0xf0b4cf48, 0x4e0ffbb8,
    0x72aad10d, 0x26c53a3d, 0xf2bce0f6, 0xb4557581, 0x4a257fdd, 0x8c3182a2, 0xab0b3b86, 0x3d5dfb14,
    0x4f103634, 0xd37b52d7, 0x444eff16, 0xeb0a33d1, 0x6ca86f6e, 0x00284ba7, 0x08387cfa, 0x5fb37586,
];

struct V5ProcessState {
    device_token: String,
    started_ms: i64,
}

fn v5_process_state() -> &'static V5ProcessState {
    static STATE: OnceLock<V5ProcessState> = OnceLock::new();
    STATE.get_or_init(|| {
        let mut raw = [0u8; 18];
        rand::thread_rng().fill_bytes(&mut raw);
        let nonce = URL_SAFE_NO_PAD.encode(raw);
        let device_token = format!("A{nonce}");
        V5ProcessState {
            device_token,
            started_ms: now_ms() as i64,
        }
    })
}

fn v5_magic() -> &'static [u8; 16] {
    static MAGIC: OnceLock<[u8; 16]> = OnceLock::new();
    MAGIC.get_or_init(|| hex::decode(V5_MAGIC_HEX).unwrap().try_into().unwrap())
}

fn v5_sign_key() -> &'static [u8; 32] {
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    KEY.get_or_init(|| hex::decode(V5_SIGN_KEY_HEX).unwrap().try_into().unwrap())
}

fn v5_sbox() -> &'static [u8; 1024] {
    static SBOX: OnceLock<[u8; 1024]> = OnceLock::new();
    SBOX.get_or_init(|| hex::decode(V5_SBOX_HEX).unwrap().try_into().unwrap())
}

fn put_varint(out: &mut Vec<u8>, mut n: u64) {
    while n > 127 {
        out.push(((n & 127) | 128) as u8);
        n >>= 7;
    }
    out.push(n as u8);
}

fn pf_sint(out: &mut Vec<u8>, tag: u64, n: i64) {
    let zz: u64 = if n < 0 {
        let abs = (n as i128).unsigned_abs() as u64;
        abs.wrapping_mul(2).wrapping_sub(1)
    } else {
        (n as u64).wrapping_mul(2)
    };
    put_varint(out, tag << 3);
    put_varint(out, zz);
}

fn pf_float(out: &mut Vec<u8>, tag: u64, v: f32) {
    put_varint(out, (tag << 3) | 5);
    out.extend_from_slice(&v.to_le_bytes());
}

fn pf_bytes(out: &mut Vec<u8>, tag: u64, data: &[u8]) {
    if data.is_empty() {
        return;
    }
    put_varint(out, (tag << 3) | 2);
    put_varint(out, data.len() as u64);
    out.extend_from_slice(data);
}

fn pf_str(out: &mut Vec<u8>, tag: u64, s: &str) {
    pf_bytes(out, tag, s.as_bytes());
}

fn get_iv(mut value: u32, data: &[u8]) -> u32 {
    for (i, &b) in data.iter().enumerate() {
        let bv = b as u32;
        if (i & 1) == 0 {
            value = (value >> 4) ^ value ^ (value << 6) ^ bv;
        } else {
            value = !((value >> 7) ^ value ^ (bv | (value << 12)));
        }
    }
    value
}

fn branch_v5(query_sm3: &[u8; 32], body_md5: &[u8; 16], ts: u32) -> u32 {
    get_iv(
        get_iv(get_iv(0x20230928, query_sm3), body_md5),
        &ts.to_le_bytes(),
    ) & 15
}

fn sum_md5(bytes: &[u8]) -> u32 {
    let mut check: u32 = 0x20220420;
    for i in 0..12 {
        let shift = if (i & 1) == 0 { 3 } else { 5 };
        let temp = (check >> shift) ^ check;
        let b = bytes[i] as u32;
        check = if (i & 1) == 0 {
            (b ^ (check << 7)) ^ temp
        } else {
            (!(b | (check << 11))) ^ temp
        };
    }
    (check | 4) ^ 0x1000000
}

fn hash_f13_v5(query_sm3: &[u8; 32], body_md5: &[u8; 16], ts: u32) -> [u8; 20] {
    let seed: u32 = 0x9d4a97c2;
    let count = seed.wrapping_add(ts);
    let table: [u32; 64] =
        std::array::from_fn(|i| V5_HASH_TABLE[i].rotate_right(count.wrapping_add(1)));
    let shift = (count.wrapping_add(2)) & 7;
    let pad: [u8; 4] = [0xfa, 0x45, 0x61, 0xd7]
        .map(|v: u32| ((v | (v << 8)) >> shift) as u8);

    let mut data = Vec::with_capacity(64);
    data.extend_from_slice(query_sm3);
    data.extend_from_slice(body_md5);
    data.extend_from_slice(&ts.to_le_bytes());
    data.extend_from_slice(&pad);
    data.extend_from_slice(&[0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0xa0]);

    let mut schedule = Vec::with_capacity(128);
    for chunk in data.chunks_exact(4) {
        schedule.push(u32::from_be_bytes(chunk.try_into().unwrap()));
    }
    for i in 0..112 {
        let x = schedule[i + 1];
        let y = schedule[i + 14];
        let w = schedule[i]
            .wrapping_add(schedule[i + 9])
            .wrapping_add(x.rotate_left(14) ^ x.rotate_left(25) ^ (x >> 3))
            .wrapping_add(y.rotate_left(13) ^ y.rotate_left(15) ^ (y >> 10));
        schedule.push(w);
    }

    let initial: [u32; 8] = [
        0x7aba4fc8, 0x67166507, 0x6403fa00, 0x340f512f, 984304912, 3005047866, 2874125293,
        2152413264,
    ]
    .map(|v: u32| v.rotate_right(count));

    let mut state = initial;
    // v5 branch 12 状态选择：(1,3,4,0,6,5,2,0,7,7)，共 96 轮。
    for i in 0..96u32 {
        let base = seed.wrapping_add(i);
        let n1 = ((state[4] ^ state[0]) & state[1]) ^ state[4];
        let n2 = state[1].rotate_left(26) ^ state[1].rotate_left(21) ^ state[1].rotate_left(7);
        let n4 = schedule[(base & 127) as usize]
            .wrapping_add(n1)
            .wrapping_add(n2)
            .wrapping_add(table[(base & 63) as usize])
            .wrapping_add(state[6]);
        let n5 = state[3].rotate_left(30) ^ state[3].rotate_left(19) ^ state[3].rotate_left(10);
        let n6 = (state[3] & state[5]) | ((state[3] | state[5]) & state[2]);
        let old = state[7];
        state.rotate_right(1);
        state[7] = n5.wrapping_add(n6).wrapping_add(n4);
        state[0] = old.wrapping_add(n4);
    }

    let mut output = [0u8; 32];
    for i in 0..8 {
        let word = state[i].wrapping_add(initial[i]).to_be_bytes();
        output[i * 4..i * 4 + 4].copy_from_slice(&word);
    }
    let mut folded = [0u8; 16];
    for i in 0..16 {
        folded[i] = output[i] ^ output[i + 16];
    }
    let tail = (sum_md5(&folded) | 0x20).to_le_bytes();
    let mut out = [0u8; 20];
    out[..16].copy_from_slice(&folded);
    out[16..20].copy_from_slice(&tail);
    out
}

struct CarrierV5 {
    box_slice: [u8; 256],
    con: [usize; 4],
    order: [usize; 16],
    keys: [[u8; 4]; 12],
}

impl CarrierV5 {
    fn new(key: &[u8; 16], ts: u32) -> Self {
        let word = (ts & 3) as usize;
        let sb = v5_sbox();
        let mut box_slice = [0u8; 256];
        box_slice.copy_from_slice(&sb[word * 256..(word + 1) * 256]);
        let con_tbl = [[2, 0, 3, 1], [1, 3, 2, 0], [3, 2, 1, 0], [2, 3, 1, 0]];
        let order_tbl = [
            [0, 9, 14, 15, 4, 13, 2, 7, 8, 1, 6, 3, 12, 5, 10, 11],
            [0, 9, 14, 11, 4, 13, 2, 3, 8, 1, 6, 15, 12, 5, 10, 7],
            [0, 9, 14, 3, 4, 13, 2, 15, 8, 1, 6, 11, 12, 5, 10, 7],
            [0, 9, 14, 15, 4, 13, 2, 3, 8, 1, 6, 11, 12, 5, 10, 7],
        ];
        let initial_tbl = [0xbbb5de72u32, 0xd4638d5b, 0x92a5f73b, 0x89f8a1c9];
        let initial = initial_tbl[word];
        let init_bytes = initial.to_le_bytes();
        let mut expanded = [0u8; 48];
        for i in 0..16 {
            expanded[i] = init_bytes[i % 4] ^ key[i];
        }
        let mut rounds: u32 = 8;
        for i in 4..12 {
            let at = 4 * (i - 1);
            let mut a = expanded[at];
            let mut b = expanded[at + 1];
            let mut c = expanded[at + 2];
            let mut d = expanded[at + 3];
            if (i & 3) == 0 {
                let temp = ((initial >> (rounds & 24)) as u8) ^ box_slice[b as usize];
                b = box_slice[c as usize];
                c = box_slice[d as usize];
                d = box_slice[a as usize];
                a = temp;
            }
            rounds += 2;
            expanded[at + 4] = a ^ expanded[at - 12];
            expanded[at + 5] = b ^ expanded[at - 11];
            expanded[at + 6] = c ^ expanded[at - 10];
            expanded[at + 7] = d ^ expanded[at - 9];
        }
        let mut keys = [[0u8; 4]; 12];
        for i in 0..12 {
            keys[i].copy_from_slice(&expanded[i * 4..i * 4 + 4]);
        }
        Self {
            box_slice,
            con: con_tbl[word],
            order: order_tbl[word],
            keys,
        }
    }

    fn add_round_key(&self, rows: &mut [[u8; 4]; 4], offset: usize) {
        for i in 0..4 {
            for j in 0..4 {
                rows[i][j] ^= self.keys[offset + i][self.con[j]];
            }
        }
    }

    fn block(&self, value: &[u8; 16]) -> [u8; 16] {
        let mut rows = [[0u8; 4]; 4];
        for i in 0..4 {
            rows[i].copy_from_slice(&value[i * 4..i * 4 + 4]);
        }
        self.add_round_key(&mut rows, 0);
        let xt = |x: u8| -> u8 { (x << 1) ^ if (x & 128) != 0 { 0x1b } else { 0 } };
        for round in 1..=2 {
            let mut before = [[0u8; 4]; 4];
            for i in 0..4 {
                for j in 0..4 {
                    before[i][j] = self.box_slice[rows[i][j] as usize];
                }
            }
            let mut flat = [0u8; 16];
            for i in 0..4 {
                flat[i * 4..i * 4 + 4].copy_from_slice(&before[self.con[i]]);
            }
            for i in 0..4 {
                for j in 0..4 {
                    rows[i][j] = flat[self.order[i * 4 + j]];
                }
            }
            if round == 1 {
                let old = rows;
                for i in 0..4 {
                    for j in 0..4 {
                        rows[i][j] = old[i][self.con[j]];
                    }
                }
                for i in 0..4 {
                    let t = rows[0][i] ^ rows[1][i] ^ rows[2][i] ^ rows[3][i];
                    let u = rows[0][i];
                    rows[0][i] ^= t ^ xt(rows[0][i] ^ rows[1][i]);
                    rows[1][i] ^= t ^ xt(rows[1][i] ^ rows[2][i]);
                    rows[2][i] ^= t ^ xt(rows[2][i] ^ rows[3][i]);
                    rows[3][i] ^= t ^ xt(rows[3][i] ^ u);
                }
            }
            self.add_round_key(&mut rows, round * 4);
        }
        for i in 0..4 {
            for j in 0..4 {
                rows[i][j] ^= self.keys[4 + i][j];
            }
        }
        std::array::from_fn(|k| rows[k / 4][k % 4])
    }

    fn encrypt(&self, source: &[u8], iv: &[u8; 16]) -> Result<Vec<u8>, String> {
        if source.len() < 248 {
            return Err("V5 carrier 需要至少 248 字节输入".to_string());
        }
        let wire: [u8; 8] = [6, 5, 3, 4, 2, 7, 1, 0];
        let compact: [u8; 8] = [1, 7, 3, 6, 2, 0, 4, 5];
        let mut plaintext = [0u8; 32];
        for i in 0..31 {
            for j in 0..8 {
                plaintext[i] |= ((source[i * 8 + j] >> wire[j]) & 1) << compact[j];
            }
        }
        plaintext[31] = 1;

        let mut in0 = [0u8; 16];
        for i in 0..16 {
            in0[i] = plaintext[i] ^ iv[i];
        }
        let first = self.block(&in0);

        let mut in1 = [0u8; 16];
        for i in 0..16 {
            in1[i] = plaintext[16 + i] ^ first[i];
        }
        let second = self.block(&in1);

        let mut key = [0u8; 32];
        key[..16].copy_from_slice(&first);
        key[16..].copy_from_slice(&second);

        let mut out = Vec::with_capacity(1 + source.len());
        out.push(key[31]);
        let mut body = source.to_vec();
        for i in 0..31 {
            for j in 0..8 {
                let at = i * 8 + j;
                let mask = 1u8 << wire[j];
                body[at] = (body[at] & !mask) | (((key[i] >> compact[j]) & 1) << wire[j]);
            }
        }
        out.extend_from_slice(&body);
        Ok(out)
    }
}

fn xmxor(data: &[u8], key: &[u8]) -> Vec<u8> {
    let n = data.len();
    let mut enc = vec![0u8; n];
    for i in 0..n {
        let at = (i * 4) & 28;
        let d0 = key[at];
        let d1 = key[at + 1];
        let mut v = data[i].rotate_left(4).wrapping_add(d0);
        v = (!v) ^ d1;
        v = v.rotate_left(3);
        v = v.wrapping_add(d1) ^ d0;
        enc[n - i - 1] = !v;
    }
    let last = enc[n - 1] ^ enc[n - 2];
    let first = enc[0];
    enc[0] = (!last).wrapping_add(first);
    enc[1] = (enc[0] ^ enc[n - 1] ^ 254).wrapping_add(enc[1]);
    enc[2] = enc[2].wrapping_add(last.wrapping_sub(first) ^ enc[1].rotate_left(3) ^ 2);
    for i in 0..n - 4 {
        let temp = enc[i + 2].rotate_left(3) ^ enc[i + 1] ^ ((i + 3) as u8);
        enc[i + 3] = (!temp).wrapping_add(enc[i + 3]);
    }
    enc[n - 1] ^= enc[n - 2];
    let mut sum: u8 = 0;
    for b in &enc[1..] {
        sum = sum.wrapping_add(*b);
    }
    enc[0] = (enc[0] ^ enc[1]).wrapping_add(sum);
    enc
}

#[allow(clippy::too_many_arguments)]
fn medusa_v5(
    query_sm3: &[u8; 32],
    f13: &[u8; 20],
    ts: u32,
    now: u64,
    device_id: &str,
    version_name: &str,
    channel: &str,
    profile: &DeviceProfile,
    field21: i64,
) -> Result<String, String> {
    let flags = [0u8; 8];
    let st = v5_process_state();
    let brand = if profile.device_brand.is_empty() {
        "HONOR"
    } else {
        profile.device_brand
    };
    let model = profile.device_model;
    let os_version = profile.os_version;
    let os_api = profile.os_api as i64;

    let mut rng = rand::thread_rng();
    let env_launch = 100 + (rng.next_u32() % 21) as i64;
    let env_pid = 10001 + (rng.next_u32() % 2000) as i64;
    let msg_rand = rng.next_u32() as i64;
    let nonce = rng.next_u32();
    let xm_rand = rng.next_u32();

    let mut device = Vec::with_capacity(256);
    pf_sint(&mut device, 1, 1);
    pf_sint(&mut device, 2, 2);
    pf_str(&mut device, 3, "8662");
    pf_str(&mut device, 4, device_id);
    pf_str(&mut device, 5, &st.device_token);
    pf_str(&mut device, 6, "!noperm!");
    pf_sint(&mut device, 7, -888888);
    pf_sint(&mut device, 8, -888888);
    pf_sint(&mut device, 9, 3);
    pf_sint(&mut device, 10, -888888);
    pf_str(&mut device, 11, "!notset!");
    pf_str(&mut device, 12, "Asia/Shanghai,8");
    pf_str(&mut device, 13, "zh_CN");
    pf_sint(&mut device, 14, 4);
    pf_float(&mut device, 16, 0.0);
    pf_float(&mut device, 17, 0.0);
    pf_float(&mut device, 18, 0.0);
    pf_float(&mut device, 19, 0.0);
    pf_float(&mut device, 20, 0.0);
    pf_float(&mut device, 21, 0.0);
    pf_str(&mut device, 22, os_version);
    pf_sint(&mut device, 23, 41);
    pf_sint(&mut device, 24, os_api);
    pf_sint(&mut device, 25, st.started_ms);
    pf_sint(&mut device, 26, st.started_ms);
    pf_sint(&mut device, 27, st.started_ms);
    pf_sint(&mut device, 28, now as i64);
    pf_sint(&mut device, 29, -1);
    pf_str(&mut device, 30, model);
    pf_str(&mut device, 31, brand);
    pf_str(&mut device, 32, model);
    pf_str(&mut device, 33, model);
    pf_str(&mut device, 34, brand);
    pf_str(&mut device, 35, brand);
    pf_str(&mut device, 36, brand);
    pf_sint(&mut device, 38, 31);

    let mut env13 = Vec::with_capacity(24);
    pf_sint(&mut env13, 1, ts as i64);
    pf_sint(&mut env13, 2, -2);
    pf_sint(&mut env13, 4, 200);

    let mut env = Vec::with_capacity(device.len() + 96);
    pf_sint(&mut env, 1, env_launch);
    pf_sint(&mut env, 2, 247235599);
    pf_sint(&mut env, 3, 247235596);
    pf_sint(&mut env, 5, 7);
    pf_str(&mut env, 6, "v04.10.03.04-bugfix");
    pf_sint(&mut env, 7, env_pid);
    pf_str(&mut env, 8, channel);
    pf_bytes(&mut env, 12, &device);
    pf_bytes(&mut env, 13, &env13);
    pf_str(&mut env, 14, version_name);

    let mut nested = Vec::with_capacity(32);
    pf_sint(&mut nested, 1, 305);
    pf_sint(&mut nested, 2, 4);
    pf_sint(&mut nested, 3, 694367);
    pf_sint(&mut nested, 5, 1621072674);

    let mut message = Vec::with_capacity(env.len() + 256);
    pf_bytes(&mut message, 1, v5_magic());
    pf_sint(&mut message, 2, 5);
    pf_sint(&mut message, 3, msg_rand);
    pf_str(&mut message, 4, "8662");
    pf_str(&mut message, 5, device_id);
    pf_str(&mut message, 6, V5_LICENSE);
    pf_str(&mut message, 7, version_name);
    pf_str(&mut message, 8, "v04.10.03-ml-android");
    pf_sint(&mut message, 9, 0x040a0300);
    pf_bytes(&mut message, 10, &flags);
    pf_sint(&mut message, 12, ts as i64);
    pf_bytes(&mut message, 13, f13);
    pf_bytes(&mut message, 14, &query_sm3[..6]);
    pf_bytes(&mut message, 15, &nested);
    pf_str(&mut message, 16, &st.device_token);
    pf_sint(&mut message, 17, ts as i64);
    pf_str(&mut message, 20, "none");
    pf_sint(&mut message, 21, field21);
    pf_bytes(&mut message, 23, &env);
    pf_str(
        &mut message,
        24,
        r#"{"cmr":16777216,"cmr2":16777216,"un_h":11,"vpn":0,"kd":0,"dyn":"","do":1,"tk":true}"#,
    );

    let sign_key = v5_sign_key();
    let mut kh_in = Vec::with_capacity(68);
    kh_in.extend_from_slice(sign_key);
    kh_in.extend_from_slice(&nonce.to_le_bytes());
    kh_in.extend_from_slice(sign_key);
    let key_hash = sm3(&kh_in);

    let high = (nonce >> 16) & 255;
    let seed = (!(((high << 11) | (nonce >> 24)) ^ (high >> 5) ^ high)).to_le_bytes();

    let mut transformed = Vec::with_capacity(8 + message.len());
    transformed.extend_from_slice(&flags);
    transformed.extend_from_slice(&xmxor(&message, &key_hash));
    transformed.reverse();
    for i in 0..transformed.len() {
        transformed[i] ^= seed[(!i) & 3];
    }

    let check = 0x18000001u32 | (((query_sm3[0] & 63) as u32) << 14) | (((f13[0] & 63) as u32) << 8);
    let mut packed = Vec::with_capacity(11 + transformed.len());
    packed.push(0xca);
    packed.extend_from_slice(&xm_rand.to_le_bytes());
    packed.extend_from_slice(&check.to_le_bytes());
    packed.extend_from_slice(&transformed);
    packed.push((nonce >> 16) as u8);
    packed.push((nonce >> 24) as u8);

    let carrier_key = md5_bytes(&sign_key[..16]);
    let carrier_iv = md5_bytes(&sign_key[16..]);
    let encrypted = CarrierV5::new(&carrier_key, ts).encrypt(&packed, &carrier_iv)?;

    let mut prefix = [0u8; 20];
    prefix[..4].copy_from_slice(&5u32.to_le_bytes());
    prefix[4..20].copy_from_slice(v5_magic());
    let time_bytes = ts.to_le_bytes();
    for i in 0..20 {
        prefix[i] ^= time_bytes[i & 3];
    }

    let mut out = Vec::with_capacity(24 + encrypted.len());
    out.extend_from_slice(&prefix);
    out.extend_from_slice(&[(nonce & 255) as u8, ((nonce >> 8) & 255) as u8, 0, 1]);
    out.extend_from_slice(&encrypted);
    Ok(BASE64.encode(out))
}

fn helios_v5(ts: u32) -> String {
    let mut rnd = [0u8; 4];
    rand::thread_rng().fill_bytes(&mut rnd);
    let mut md5_in = Vec::with_capacity(8);
    md5_in.extend_from_slice(&rnd);
    md5_in.extend_from_slice(b"8662");
    let hex_str = hex::encode(md5_bytes(&md5_in));
    let ab = hex_str.as_bytes();
    let mut queue: Vec<u64> = (0..4)
        .map(|i| u64::from_le_bytes(ab[i * 8..i * 8 + 8].try_into().unwrap()))
        .collect();
    let mut table = Vec::with_capacity(35);
    table.push(queue[0]);
    let mut b0 = queue.remove(0);
    let mut b8 = queue.remove(0);
    for i in 0..34u64 {
        let mut x8 = b8.rotate_right(8).wrapping_add(b0) ^ i;
        queue.push(x8);
        x8 ^= b0.rotate_right(61);
        table.push(x8);
        b0 = x8;
        b8 = queue.remove(0);
    }

    let text = format!("{ts}-{V5_LICENSE}-8662");
    let pad = 16 - (text.len() % 16);
    let mut data = Vec::with_capacity(text.len() + pad);
    data.extend_from_slice(text.as_bytes());
    data.resize(text.len() + pad, pad as u8);

    let mut out = Vec::with_capacity(4 + data.len());
    out.extend_from_slice(&rnd);
    for chunk in data.chunks_exact(16) {
        let mut a = u64::from_le_bytes(chunk[..8].try_into().unwrap());
        let mut b = u64::from_le_bytes(chunk[8..16].try_into().unwrap());
        for &t in &table[..34] {
            b = t ^ a.wrapping_add(b.rotate_right(8));
            a = b ^ a.rotate_right(61);
        }
        out.extend_from_slice(&a.to_le_bytes());
        out.extend_from_slice(&b.to_le_bytes());
    }
    BASE64.encode(out)
}

pub(crate) struct SignedV5Request {
    pub url: String,
    pub khronos: String,
    pub helios: String,
    pub medusa: String,
    pub ss_stub: Option<String>,
    #[allow(dead_code)]
    pub rticket: String,
}

/// 使用 Android V5 协议签名播放模型请求。
///
/// - `gzip_body`: POST 传原始 gzip 字节数组；GET 传 `None`（内部使用空字节数组 MD5 `d41d8cd9...`，且不返回 `ss_stub`）。
/// - `base_pairs`: 除 `_rticket` 外的所有 query 参数；若含 `ts` 则会被更新为签名时间戳 `ts`。
pub(crate) fn sign_playback_v5(
    base_url: &str,
    base_pairs: &[(&str, String)],
    gzip_body: Option<&[u8]>,
    profile: &DeviceProfile,
    field21: i64,
) -> Result<SignedV5Request, String> {
    let now = now_ms();
    let ts = (now / 1000) as u32;
    let body_md5 = match gzip_body {
        Some(b) => md5_bytes(b),
        None => md5_bytes(&[]),
    };

    let mut device_id = String::new();
    let mut version_name = String::new();
    let mut channel = String::new();
    let mut normalized_pairs: Vec<(&str, String)> = Vec::with_capacity(base_pairs.len() + 1);
    for (k, v) in base_pairs {
        if *k == "_rticket" {
            continue;
        }
        let val = if *k == "ts" {
            ts.to_string()
        } else {
            v.clone()
        };
        if *k == "device_id" {
            device_id = val.clone();
        } else if *k == "version_name" {
            version_name = val.clone();
        } else if *k == "channel" {
            channel = val.clone();
        }
        normalized_pairs.push((*k, val));
    }
    if device_id.is_empty() || version_name.is_empty() || channel.is_empty() {
        return Err("V5 签名缺少必要参数（device_id / version_name / channel）".to_string());
    }

    for offset in 0..1024u64 {
        let rticket = (now + offset).to_string();
        let mut pairs = normalized_pairs.clone();
        pairs.push(("_rticket", rticket.clone()));
        let query = python_url_encode(&pairs);
        let query_sm3 = sm3(query.as_bytes());
        if branch_v5(&query_sm3, &body_md5, ts) != 12 {
            continue;
        }
        let f13 = hash_f13_v5(&query_sm3, &body_md5, ts);
        let medusa = medusa_v5(
            &query_sm3,
            &f13,
            ts,
            now,
            &device_id,
            &version_name,
            &channel,
            profile,
            field21,
        )?;
        let helios = helios_v5(ts);
        let ss_stub = gzip_body.map(|_| hex::encode_upper(body_md5));
        return Ok(SignedV5Request {
            url: format!("{base_url}?{query}"),
            khronos: ts.to_string(),
            helios,
            medusa,
            ss_stub,
            rticket,
        });
    }

    Err("未能在 1024 次尝试内命中 V5 签名分支".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_search::{current_profile, gzip_bytes};

    #[test]
    fn test_v5_sign_post_and_get() {
        let profile = current_profile();
        let base_pairs = vec![
            ("aid", "8662".to_string()),
            ("app_name", "novelread".to_string()),
            ("version_code", "74732".to_string()),
            ("version_name", "7.4.7.32".to_string()),
            ("update_version_code", "74732".to_string()),
            ("manifest_version_code", "74732".to_string()),
            ("os", "android".to_string()),
            ("ssmix", "a".to_string()),
            ("channel", "update_64".to_string()),
            ("device_platform", "android".to_string()),
            ("device_type", profile.device_model.to_string()),
            ("device_brand", profile.device_brand.to_string()),
            ("os_version", profile.os_version.to_string()),
            ("os_api", profile.os_api.to_string()),
            ("ac", "wifi".to_string()),
            ("language", "zh".to_string()),
            ("host_abi", "arm64-v8a".to_string()),
            ("iid", "1234567890123456".to_string()),
            ("cdid", "00000000-0000-4000-8000-000000000001".to_string()),
            ("device_id", "9876543210123456".to_string()),
        ];

        let gzip_body = gzip_bytes(br#"{"video_id":"123456"}"#).expect("gzip ok");
        let signed_post = sign_playback_v5(
            "https://reading.snssdk.com/novel/player/video_model/v1/",
            &base_pairs,
            Some(&gzip_body),
            &profile,
            DEFAULT_FIELD21,
        )
        .expect("sign post ok");
        let post_medusa = BASE64.decode(&signed_post.medusa).expect("valid medusa b64");
        assert!(post_medusa.len() >= 270, "medusa len={}", post_medusa.len());
        let post_helios = BASE64.decode(&signed_post.helios).expect("valid helios b64");
        assert!(post_helios.len() >= 20, "helios len={}", post_helios.len());
        assert!(signed_post.ss_stub.is_some());

        let signed_get = sign_playback_v5(
            "https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/",
            &base_pairs,
            None,
            &profile,
            DEFAULT_FIELD21,
        )
        .expect("sign get ok");
        let get_medusa = BASE64.decode(&signed_get.medusa).expect("valid medusa b64");
        assert!(get_medusa.len() >= 270, "medusa len={}", get_medusa.len());
        assert!(signed_get.ss_stub.is_none());
    }
}
