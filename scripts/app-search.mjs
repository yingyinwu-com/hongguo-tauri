// 开发态纯 Node App 端签名搜索（与 src-tauri/src/app_search.rs 完全一致的协议契约）
import crypto from 'node:crypto';
import { gzipSync } from 'node:zlib';

const REGISTER_URL = 'https://log5-applog-lf.fqnovel.com/service/2/device_register/?tt_data=a&cronet_version=8d40f833_2026-03-03&ttnet_version=4.2.243.31-douyin&use_store_region_cookie=1';
const SEARCH_API = 'https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/tab/v';
const SEARCH_UA = 'com.phoenix.read/72232 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3)';
const KDF_SALT = Buffer.from('4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58', 'hex');
const SIGN_KEY = Buffer.from('8ebdfa3806ecc5cee79423e6029ed82540bc2218bb7eaef71cb691f7aa8aa2f5', 'hex');
const AES_V3_KEY = Buffer.from('f1593376766ea98d34f31b057a9d5be4', 'hex');
const AES_V3_IV = Buffer.from('1fe109a4125283f418de9e051a969e12', 'hex');
const SBOX = Buffer.from('+n0Ia5xZs0sEXznQOEqRmQBnpiCf9U2Ccybu3xhmgzOAAxn72f6uqqmwUsYL83klTni0NqxdGieeiNu9PGPsSRXBMB/cuFbUbM3KCUPINaPvHvSW0vwOcnuUhNHqRVpiAj/TEoE0K91+5ijypUYTATsh9mE3KSoN7Yyvv51cuyR2D3XkU4nhmI2xmmVwT1RMWKtub4sjxAcRDLrPoKSO2AU9FLLadMPX577Wf95IFj6FkKFVt3dCIsmGUC4X+WQxLJvxbRxEaOPpqJOXyzJX6+Vxaq3AzMfF/WAdoi1Hp+JRaV56zgpBtpWP97mH4DoGEIq1+FvV8LyS/3wvwugbQOwb2r26mJEMsiuDQTRn+wrYdrVGBVlhI3WQhyrjUBVMrLF5667llUcEaPCGPVGLD8qO5LlO8hKCvA7V9+8oJc9bXelqVQLhM76T5/WtnT45JKji+hdX0HoNCDDWuKON/QeaxB5uImSX0h2wv0VmP2zd2yeApxHcpsVS+MC2yFwAc2B7oBkTqsk1SEvTpM2fmfMQREBUfin0Bh+iq6EvPPavhWI2IX9e3yAas7Tm/3KEj2UmlFp36kN4x0rMLBRrxuh0U/zUHM4xcAMYjJY4MonxOl/X+alpt2M3WMI7w3HLnpIBigtNiJu7T21v4P6lSd5WFgntnMEt7oF92XzRLkJbTcGmXepE/UVOG6E/0YnhfS+q26utWcuxzpooyeD2cDlK1/8w9d28VzsRjbLuALbmGlp8+d7EzS6Au7lMpZ+ECMZvQmzwJ+eLOpxR+2chdUExp8ogQyq3v9l68rX4jCwjg0+PYKAEEzcU4wHFY2ZcdIHfWL1okD3SszT0GZMyKdZJrg1L2AeerB4tC0C4crp2EHGo5FYdSP7lwkeR2ocmnR+Ia8CYviUJlzOjhRZef9xuVOn3qcjow3fQgivsAmKKkg4+sA8F8/GWeDiGNhg8JM8KtFPMYWWkx5TVFX5t73kiNRJqjlIGVXtGZFCV4gzt0xcDopuZ6xz8r9Rzafpf9ywev8jh8592gHFIqpStZPuJxmDDMrNN0uBE3V+oscdoIzTJbRJ/t+sVvqnReJOgDJKk10fjisJwqyZBmnmn2BSFj8BvVtCMEbkuPOKdzw7eA11GPs04Qw8zWtkaZWwiO/wwpojqN6K0jY5RnNZA7vn4hPSul+nKCkVnVwQvg1zVxcSCtqORmB9KrJaBbssbCQivGJVJfVTt+hYxOtq4ZvWl8f4QAQZ0zGPffCgl9s6yT4vlvIdpu4YhBwA25wtQWZsc6GJYGWHyvSdeuh3mmUI9DSq13Fsp8C1MU3tqc04/df9LoTUXVXI5INOw/e8C7Hd+5CvbkMEFnnrUUmskEw==', 'base64');

const PROCESS_NONCE = crypto.randomBytes(18).toString('base64url');
const PROCESS_STARTED = Date.now();
let cachedDevice = null;
let pendingDevice = null;

function u32(v) { return Number(v) >>> 0; }
function rol32(v, c) { const n = c & 31, x = u32(v); return u32((x << n) | (x >>> (32 - n))); }
function ror32(v, c) { const n = c & 31, x = u32(v); return u32((x >>> n) | (x << (32 - n))); }
function ror64(v, c) { const n = BigInt(c) & 63n, x = BigInt.asUintN(64, BigInt(v)); return BigInt.asUintN(64, (x >> n) | (x << (64n - n))); }
function le32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(u32(v)); return b; }
function be32(v) { const b = Buffer.alloc(4); b.writeUInt32BE(u32(v)); return b; }
function zigzag(v) { const n = BigInt(v); return n < 0n ? ((-n) * 2n - 1n) : n * 2n; }
function varint(v) { let n = BigInt(v); const out = []; while (n > 127n) { out.push(Number((n & 127n) | 128n)); n >>= 7n; } out.push(Number(n)); return Buffer.from(out); }
function pf(tag, value, type = 'string') {
  if (value === undefined || value === null || value === '') return Buffer.alloc(0);
  if (type === 'bytes' || type === 'string' || type === 'message') {
    const body = type === 'bytes' ? Buffer.from(value) : type === 'message' ? value : Buffer.from(String(value));
    return Buffer.concat([varint((BigInt(tag) << 3n) | 2n), varint(body.length), body]);
  }
  if (type === 'float') { const body = Buffer.alloc(4); body.writeFloatLE(Number(value)); return Buffer.concat([varint((BigInt(tag) << 3n) | 5n), body]); }
  return Buffer.concat([varint(BigInt(tag) << 3n), varint(type === 'sint' ? zigzag(value) : value)]);
}
function proto(fields) { return Buffer.concat(fields.map(([t, v, ty]) => pf(t, v, ty))); }

function sm3(input) {
  const source = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const data = Buffer.alloc(Math.ceil((source.length + 9) / 64) * 64);
  source.copy(data);
  data[source.length] = 0x80;
  data.writeBigUInt64BE(BigInt(source.length) * 8n, data.length - 8);
  const state = new Uint32Array([0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600, 0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e]);
  const words = new Uint32Array(68);
  const rot = (x, n) => ((x << (n & 31)) | (x >>> ((32 - n) & 31))) >>> 0;
  for (let off = 0; off < data.length; off += 64) {
    for (let i = 0; i < 16; i++) words[i] = data.readUInt32BE(off + i * 4);
    for (let i = 16; i < 68; i++) {
      const x = words[i - 16] ^ words[i - 9] ^ rot(words[i - 3], 15);
      words[i] = x ^ rot(x, 15) ^ rot(x, 23) ^ rot(words[i - 13], 7) ^ words[i - 6];
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let i = 0; i < 64; i++) {
      const a12 = rot(a, 12);
      const s1 = rot((a12 + e + rot(i < 16 ? 0x79cc4519 : 0x7a879d8a, i)) >>> 0, 7);
      const s2 = s1 ^ a12;
      const ff = i < 16 ? a ^ b ^ c : (a & b) | (a & c) | (b & c);
      const gg = i < 16 ? e ^ f ^ g : (e & f) | (~e & g);
      const t1 = (ff + d + s2 + (words[i] ^ words[i + 4])) >>> 0;
      const t2 = (gg + h + s1 + words[i]) >>> 0;
      d = c; c = rot(b, 9); b = a; a = t1;
      h = g; g = rot(f, 19); f = e;
      e = (t2 ^ rot(t2, 9) ^ rot(t2, 17)) >>> 0;
    }
    const next = [a, b, c, d, e, f, g, h];
    for (let i = 0; i < 8; i++) state[i] ^= next[i];
  }
  const digest = Buffer.alloc(32);
  for (let i = 0; i < 8; i++) digest.writeUInt32BE(state[i], i * 4);
  return digest;
}

function getIv(iv, data) { let v = u32(iv); for (let i = 0; i < data.length; i++) v = (i & 1) === 0 ? u32((v >>> 4) ^ v ^ (v << 6) ^ data[i]) : u32(~((v >>> 7) ^ v ^ (data[i] | (v << 12)))); return v; }
function branchOf(query, khronos) { const iv = getIv(getIv(getIv(0x20230928, sm3(query)), Buffer.alloc(16)), le32(khronos)); const low = iv & 15; return low - (((low * 171) >> 9) * 3); }
function sumMd5(data) { let check = 0x20220420; for (let i = 0; i < 12; i++) { const t = (i & 1) === 0 ? (check >>> 3) ^ check : (check >>> 5) ^ check; check = (i & 1) === 0 ? data[i] ^ (check << 7) : data[i] | (check << 11); if ((i & 1) !== 0) check = ~check; check = u32(check ^ t); } return u32((check | 4) ^ 0x1000000); }
function bxor(a, b) { const out = Buffer.alloc(Math.min(a.length, b.length)); for (let i = 0; i < out.length; i++) out[i] = a[i] ^ b[i]; return out; }

function hashF13(querySm3, bodyMd5, tsBytes, khronos) {
  const iv = getIv(getIv(getIv(0x20230928, querySm3), bodyMd5), tsBytes);
  const low = iv & 15, ivV0 = (low * 171) >> 9;
  const ivV1 = [0xc4a78580, 0xb3c0fd39, 0xc58c5686, 0xc9aa3ba7, 0xf5a7adf2, 0x963c2ed1][ivV0];
  const countV1 = (ivV1 + khronos + 1) & 255, countV2 = u32(ivV1 + khronos);
  const tt02 = [0xebb64faf,0x7aadcc2,0xcf3187bf,0xe01138ff,0x6d0bfcff,0x5a30a3be,0xb41ad638,0x34180eb8,0xf233eb6f,0xb1a584cc,0xccc30dc7,0x47d1db51,0xd55653de,0x70a84fa1,0x57473c12,0xf76f0288,0x2c077f0a,0xda0dcad0,0xfbb86f6c,0xfdc4cf00,0x688a020d,0xe676c6a6,0x8cd6338b,0x1a3c8d0e,0xcce8b06b,0x6ad0ed0b,0xa0522717,0xdc71ac83,0x2285db71,0xd5b4dda6,0x736f8650,0x6560306c,0x617ce2a6,0xe423417e,0xa40e143,0x544e4032,0x88dffb2a,0x716c1ae0,0x4c467a88,0x5b23bb3,0xe1d0b866,0xbaa3dcb8,0xae3374d3,0xc3381a50,0x1702f75b,0xfe6da368,0xf0b4cf48,0x4e0ffbb8,0x72aad10d,0x26c53a3d,0xf2bce0f6,0xb4557581,0x4a257fdd,0x8c3182a2,0xab0b3b86,0x3d5dfb14,0x4f103634,0xd37b52d7,0x444eff16,0xeb0a33d1,0x6ca86f6e,0x284ba7,0x8387cfa,0x5fb37586];
  const tt = tt02.map((v) => ror32(v, countV1));
  const n0 = (countV2 + 2) & 7;
  const pad = Buffer.from([0xfa, 0x45, 0x61, 0xd7].map((v) => ((v | (v << 8)) >> n0) & 255));
  const data = Buffer.concat([querySm3, bodyMd5, tsBytes, pad, Buffer.from('00000000000001a0', 'hex')]);
  const di = []; for (let i = 0; i < data.length; i += 4) di.push(data.readUInt32BE(i));
  let di0 = di[0];
  for (let i = 0; i < 112; i++) {
    const di1 = di[i + 1], di14 = di[i + 14];
    di.push(u32(di0 + di[i + 9] + (rol32(di1, 14) ^ rol32(di1, 25) ^ (di1 >>> 3)) + (rol32(di14, 13) ^ rol32(di14, 15) ^ (di14 >>> 10))));
    di0 = di1;
  }
  const init = [0x7aba4fc8,0x67166507,0x6403fa00,0x340f512f,984304912,3005047866,2874125293,2152413264].map((v) => ror32(v, countV2 & 31));
  const chosen = [[101,5,7,6,3,2,1,0,5,4,3],[96,0,6,7,5,3,2,1,5,4,4],[96,7,6,2,1,4,0,5,4,3,5],[99,3,6,2,4,5,1,0,0,7,6],[96,0,5,6,7,3,1,2,5,4,4],[100,2,0,3,5,4,6,7,2,1,5]][ivV0];
  let d = init.slice();
  for (let i = 0; i < chosen[0]; i++) {
    const base = ivV1 + i;
    const n1 = ((d[chosen[3]] ^ d[chosen[4]]) & d[chosen[1]]) ^ d[chosen[3]];
    const n2 = rol32(d[chosen[1]],26) ^ rol32(d[chosen[1]],21) ^ rol32(d[chosen[1]],7);
    const n4 = u32(di[base & 127] + n1 + n2 + tt[base & 63] + d[chosen[5]]);
    const n5 = rol32(d[chosen[2]],30) ^ rol32(d[chosen[2]],19) ^ rol32(d[chosen[2]],10);
    const n6 = (d[chosen[2]] & d[chosen[6]]) | ((d[chosen[2]] | d[chosen[6]]) & d[chosen[7]]);
    const old = d[chosen[9]];
    d.unshift(d.pop());
    d[chosen[10]] = u32(n5 + n6 + n4);
    d[chosen[8]] = u32(old + n4);
  }
  const ret = Buffer.alloc(32); for (let i = 0; i < 8; i++) ret.writeUInt32BE(u32(d[i] + init[i]), i * 4);
  const folded = bxor(ret.subarray(0, 16), ret.subarray(16));
  return Buffer.concat([folded, le32(sumMd5(folded))]);
}

function revBits(v) { let r = 0; for (let i = 0; i < 8; i++) r = (r << 1) | ((v >> i) & 1); return r; }
function xGorgon(query, khronos, random) {
  const input = Buffer.concat([crypto.createHash('md5').update(query).digest().subarray(0, 4), Buffer.alloc(8), le32(67503104), be32(khronos)]);
  const key = [0x4a, 0x40, 0x16, (random >> 8) & 255, 0x47, 0x6c, 0x01, random & 255];
  const s = Array.from({ length: 256 }, (_v, i) => i); let j = 0;
  for (let i = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; s[i] = s[j]; }
  let i = 0; j = 0;
  const out = Buffer.from([...input].map((val) => { i += 1; const x = s[i]; j += x; const y = s[j & 255]; s[i] = y; return val ^ s[(y + y) & 255]; }));
  for (let k = 0; k < out.length; k++) { const v = ((out[k] >> 4) | (out[k] << 4)) & 255; const next = k + 1 < out.length ? out[k + 1] : out[0]; out[k] = (~(revBits((next ^ v) & 255) ^ 20)) & 255; }
  return Buffer.concat([Buffer.from('8404', 'hex'), Buffer.from([random & 255, (random >> 8) & 255, 0x40, 0x01]), out]).toString('hex');
}

function helios(khronos) {
  const random = Math.floor(Math.random() * 0x100000000);
  const ascii = Buffer.from(crypto.createHash('md5').update(Buffer.concat([le32(random), Buffer.from('8662')])).digest('hex'), 'ascii');
  const words = []; for (let i = 0; i < 4; i++) words.push(ascii.readBigUInt64LE(i * 8));
  const table = [words[0]]; let b0 = words[0], b8 = words[1]; words.splice(0, 2);
  for (let i = 0; i < 34; i++) { let x8 = BigInt.asUintN(64, ror64(b8, 8) + b0); x8 ^= BigInt(i); words.push(x8); x8 = BigInt.asUintN(64, x8 ^ ror64(b0, 61)); table.push(x8); b0 = x8; b8 = words.shift(); }
  const text = Buffer.from(`${khronos}-1588093228-8662`);
  const pad = Buffer.alloc(Math.ceil((text.length + 1) / 16) * 16, 16 - (text.length % 16)); text.copy(pad);
  const out = [];
  for (let at = 0; at < pad.length; at += 16) {
    let a = pad.readBigUInt64LE(at), b = pad.readBigUInt64LE(at + 8);
    for (let i = 0; i < 34; i++) { b = BigInt.asUintN(64, table[i] ^ (a + ror64(b, 8))); a = BigInt.asUintN(64, b ^ ror64(a, 61)); }
    const blk = Buffer.alloc(16); blk.writeBigUInt64LE(a); blk.writeBigUInt64LE(b, 8); out.push(blk);
  }
  return Buffer.concat([le32(random), ...out]).toString('base64');
}

function xorBytes(a, b) { const out = Buffer.from(a); for (let i = 0; i < out.length; i++) out[i] ^= b[i % b.length]; return out; }
function aesV3Encrypt(data, khronos) {
  const ws = khronos & 3;
  const box = SBOX.subarray(ws * 256, (ws + 1) * 256);
  const con2 = [[1,0,2,3],[2,0,3,1],[0,1,3,2],[1,0,2,3]][ws];
  const order = [[0,9,14,11,4,13,2,7,8,1,6,15,12,5,10,3],[0,9,14,15,4,13,2,7,8,1,6,3,12,5,10,11],[0,9,14,7,4,13,2,11,8,1,6,3,12,5,10,15],[0,9,14,11,4,13,2,7,8,1,6,15,12,5,10,3]][ws];
  const init = [0xca025ddc,0x823dc546,0xc9420583,0xc298225f][ws];
  const initial = Buffer.alloc(16); for (let i = 0; i < 4; i++) initial.writeUInt32LE(init, i * 4);
  const expanded = Buffer.concat([xorBytes(initial, AES_V3_KEY), Buffer.alloc(32)]);
  let rounds = 8;
  for (let i = 4; i < 12; i++) {
    const at = 4 * (i - 1); let a = expanded[at], b = expanded[at+1], c = expanded[at+2], d = expanded[at+3];
    if ((i & 3) === 0) { const t = (u32(init >> (rounds & 24)) ^ box[b]) & 255; b = box[c]; c = box[d]; d = box[a]; a = t; }
    rounds += 2;
    expanded[at+4] = a ^ expanded[at-12]; expanded[at+5] = b ^ expanded[at-11]; expanded[at+6] = c ^ expanded[at-10]; expanded[at+7] = d ^ expanded[at-9];
  }
  const keys = Array.from({ length: 12 }, (_v, i) => Array.from(expanded.subarray(i * 4, i * 4 + 4)));
  const block = (val) => {
    let rows = Array.from({ length: 4 }, (_v, i) => Array.from(val.subarray(i * 4, i * 4 + 4)));
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] ^= keys[i][con2[j]];
    for (let r = 1; r < 3; r++) {
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] = box[rows[i][j]];
      let old = rows.map((x) => x.slice()); for (let i = 0; i < 4; i++) rows[i] = old[con2[i]];
      const flat = rows.flat(); for (let i = 0; i < 16; i++) rows[Math.floor(i / 4)][i % 4] = flat[order[i]];
      if (r === 1) {
        old = rows.map((x) => x.slice()); for (let i = 0; i < 4; i++) rows[i] = con2.map((x) => old[i][x]);
        for (let i = 0; i < 4; i++) {
          const t = rows[0][i]^rows[1][i]^rows[2][i]^rows[3][i], u = rows[0][i];
          const xt = (x) => ((x << 1) ^ ((x & 128) ? 0x1b : 0)) & 255;
          rows[0][i] ^= t ^ xt(rows[0][i]^rows[1][i]); rows[1][i] ^= t ^ xt(rows[1][i]^rows[2][i]);
          rows[2][i] ^= t ^ xt(rows[2][i]^rows[3][i]); rows[3][i] ^= t ^ xt(rows[3][i]^u);
        }
      }
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] ^= keys[r*4+i][con2[j]];
    }
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] ^= keys[4+i][j];
    return Buffer.from(rows.flat());
  };
  const src = Buffer.from(data), pt = Buffer.alloc(32);
  for (let i = 0; i < 31; i++) { const at = i * 8; pt[i] = ((src[at]>>4)&2)|(src[at+1]&64)|((src[at+2]>>2)&1)|((src[at+3]<<3)&128)|((src[at+4]>>1)&4)|((src[at+5]<<3)&16)|((src[at+6]<<5)&32)|((src[at+7]>>4)&8); }
  pt[31] = 1;
  const blks = []; let prev = Buffer.from(AES_V3_IV);
  for (let i = 0; i < 32; i += 16) { const v = block(xorBytes(pt.subarray(i, i + 16), prev)); blks.push(v); prev = v; }
  const key = Buffer.concat(blks), out = Buffer.from(src);
  for (let i = 0; i < 31; i++) { const at = i * 8, k = key[i]; out[at] = (out[at]&0xdf)|((k<<4)&32); out[at+1] = (out[at+1]&0xbf)|(k&64); out[at+2] = (out[at+2]&0xfb)|((k<<2)&4); out[at+3] = (out[at+3]&0xef)|((k>>3)&16); out[at+4] = (out[at+4]&0xf7)|((k+k)&8); out[at+5] = (out[at+5]&0xfd)|((k>>3)&2); out[at+6] = (out[at+6]&0xfe)|((k>>5)&1); out[at+7] = (out[at+7]&0x7f)|((k<<4)&128); }
  return Buffer.concat([key.subarray(-1), out]);
}

function xmxor(data, key) {
  const enc = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) {
    const at = (i * 4) & 28, d0 = key[at], d1 = key[at + 1];
    let d2 = (((data[i] << 4) | (data[i] >>> 4)) & 255) + d0;
    d2 = (~d2) ^ d1; d2 = (((d2 & 255) << 3) | ((d2 & 255) >>> 5)) & 255;
    d2 = (d2 + d1) & 255; d2 = (d2 ^ d0) & 255; enc[data.length - i - 1] = (~d2) & 255;
  }
  const last = enc[enc.length-1] ^ enc[enc.length-2], first = enc[0];
  enc[0] = (~last + first) & 255;
  enc[1] = ((enc[0] ^ enc[enc.length-1] ^ 254) + enc[1]) & 255;
  enc[2] = (enc[2] + ((last - first) ^ (((enc[1] << 3) | (enc[1] >>> 5)) & 255) ^ 2)) & 255;
  for (let i = 0; i < enc.length - 4; i++) { const t = (((enc[i+2]<<3)|(enc[i+2]>>>5))&255)^enc[i+1]^(i+3); enc[i+3] = (~t + enc[i+3]) & 255; }
  enc[enc.length-1] ^= enc[enc.length-2];
  let sum = 0; for (let i = 0; i < enc.length - 1; i++) sum += enc[i + 1];
  enc[0] = ((enc[0] ^ enc[1]) + sum) & 255;
  return enc;
}

function buildMedusa(query, khronos, deviceId) {
  const bodyMd5 = Buffer.alloc(16), querySm3 = sm3(query), qbt = hashF13(querySm3, bodyMd5, le32(khronos), khronos);
  const devP = proto([[1,1,'sint'],[2,2,'sint'],[3,'8662'],[4,deviceId],[5,PROCESS_NONCE],[6,'!noperm!'],[7,-888888,'sint'],[8,-888888,'sint'],[9,3,'sint'],[10,-888888,'sint'],[11,'!notset!'],[12,'Asia/Shanghai,8'],[13,'zh_CN'],[14,4,'sint'],[16,0,'float'],[17,0,'float'],[18,0,'float'],[19,0,'float'],[20,0,'float'],[21,0,'float'],[22,'16'],[23,41,'sint'],[24,36,'sint'],[25,PROCESS_STARTED,'sint'],[26,PROCESS_STARTED,'sint'],[27,PROCESS_STARTED,'sint'],[28,PROCESS_STARTED,'sint'],[29,-1,'sint'],[30,'25053RT47C'],[31,'Redmi'],[32,'25053RT47C'],[33,'25053RT47C'],[34,'Xiaomi'],[35,'Redmi'],[36,'Redmi'],[38,31,'sint']]);
  const env = proto([[1,100+Math.floor(Math.random()*21),'sint'],[2,146331399,'sint'],[3,146331396,'sint'],[5,7,'sint'],[6,'v04.06.04.03-bugfix'],[7,10001+Math.floor(Math.random()*2000),'sint'],[12,devP,'message'],[13,proto([[1,khronos,'sint'],[2,-2,'sint'],[4,200,'sint']]),'message'],[14,'7.2.2.32']]);
  const msg = proto([[1,Buffer.from('f7e85ffad7d7dc3bd62ac87057cf6118','hex'),'bytes'],[2,3,'sint'],[3,Math.floor(Math.random()*0x100000000),'sint'],[4,'8662'],[5,deviceId],[6,'1588093228'],[7,'7.2.2.32'],[8,'v04.06.04-ml-android'],[9,67503104,'sint'],[10,Buffer.from('4001000000000000','hex'),'bytes'],[12,khronos,'sint'],[13,qbt,'bytes'],[14,querySm3.subarray(0,6),'bytes'],[15,proto([[1,111,'sint'],[2,10,'sint'],[3,694367,'sint'],[5,586952199,'sint']]),'message'],[16,PROCESS_NONCE],[17,khronos,'sint'],[19,sm3(Buffer.concat([Buffer.from(query),bodyMd5,Buffer.from('none')])),'bytes'],[20,'none'],[21,312,'sint'],[23,env,'message'],[24,'{"cmr":16777216,"cmr2":16777216,"un_h":1879194040,"vpn":0,"kd":0,"fkd":3672518972,"pd":-1872573247,"dyn":"","do":0,"tk":true}']]);
  const random = Math.floor(Math.random() * 0x100000000);
  const hash = sm3(Buffer.concat([SIGN_KEY, le32(random), SIGN_KEY]));
  const d1 = (random >> 16) & 255, seed = le32((~(((d1 << 11) | (random >>> 24)) ^ (d1 >> 5) ^ d1)) >>> 0);
  let tr = Buffer.concat([Buffer.from('4001000000000000', 'hex'), xmxor(msg, hash)]).reverse();
  for (let i = 0; i < tr.length; i++) tr[i] ^= seed[(~i) & 3];
  const check = ((querySm3[0] & 63) << 14) | 0x18000001 | ((qbt[0] & 63) << 8);
  const packed = Buffer.concat([Buffer.from([0x35]), le32(Math.floor(Math.random() * 0x100000000)), le32(check), tr, Buffer.from([random >> 16, random >> 24])]);
  const enc = aesV3Encrypt(packed, khronos);
  const ver = Buffer.from('03000000f7e85ffad7d7dc3bd62ac87057cf6118', 'hex'), pre = Buffer.alloc(20);
  for (let i = 0; i < 20; i += 4) pre.writeUInt32LE(u32(ver.readUInt32LE(i) ^ khronos), i);
  return Buffer.concat([pre, Buffer.from([random & 255, (random >> 8) & 255, 0, 1]), enc]).toString('base64');
}

function pyEncode(obj) {
  return Object.entries(obj).map(([k, v]) => {
    const enc = (s) => encodeURIComponent(String(s ?? '')).replace(/[!'()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return `${enc(k)}=${enc(v)}`;
  }).join('&');
}

function cleanTitle(raw) {
  return String(raw || '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

function normalizeCover(raw) {
  const s = String(raw || '').replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/&amp;/g, '&');
  return s.startsWith('//') ? `https:${s}` : /^https?:\/\//.test(s) ? s : '';
}

async function getDeviceIdentity() {
  if (cachedDevice) return cachedDevice;
  if (!pendingDevice) {
    pendingDevice = (async () => {
      const now = Date.now(), cdid = crypto.randomUUID();
      const header = {
        display_name: '红果免费短剧', update_version_code: 73932, manifest_version_code: 73932,
        app_version_minor: '7.3.9.32', aid: 8662, channel: 'update_64', package: 'com.phoenix.read',
        app_version: '7.3.9.32', version_code: 73932, sdk_version: '3.7.0-rc.34-fanqie-xiaoshuo',
        sdk_target_version: 29, git_hash: '3a88f4e', os: 'Android', os_version: '16', os_api: 36,
        device_model: '25053RT47C', device_brand: 'Redmi', device_manufacturer: 'Redmi',
        cpu_abi: 'arm64-v8a', release_build: 'b5e187f', density_dpi: 520, display_density: 'mdpi',
        resolution: '1280x2772', language: 'zh', timezone: 8, access: 'wifi', not_request_sender: 0,
        carrier: 'CHINA MOBILE', mcc_mnc: '46000', rom: 'eng.root.20231116.160340',
        rom_version: 'W528JS release-keys', cdid, sig_hash: '56a962410c494bbaf0b58dba20cae56f',
        openudid: crypto.randomBytes(8).toString('hex'), clientudid: crypto.randomUUID(),
        ipv6_list: [], region: 'CN', tz_name: 'Asia/Shanghai', tz_offset: 28800,
        sim_region: 'cn', sim_serial_number: [], oaid_may_support: false, req_id: crypto.randomUUID(),
        device_platform: 'android', custom: { account_region_src: 'fallback', account_region: 'cn', host_bit: 64, dragon_device_type: 'phone' },
        pre_installed_channel: '', apk_first_install_time: now, is_system_app: 0, sdk_flavor: 'china', guest_mode: 0,
      };
      const compressed = gzipSync(Buffer.from(JSON.stringify({ magic_tag: 'ss_app_log', header, _gen_time: now })));
      const rnd = crypto.randomBytes(32);
      const derived = crypto.createHash('sha512').update(Buffer.concat([crypto.createHash('sha512').update(rnd).digest(), KDF_SALT])).digest();
      const cipher = crypto.createCipheriv('aes-128-cbc', derived.subarray(0, 16), derived.subarray(16, 32));
      const pt = Buffer.concat([crypto.createHash('sha512').update(compressed).digest(), compressed]);
      const data = Buffer.concat([Buffer.from('746305100000', 'hex'), rnd, cipher.update(pt), cipher.final()]);
      const r = await fetch(REGISTER_URL, {
        method: 'POST',
        headers: {
          'User-Agent': SEARCH_UA, Accept: 'application/json', 'Content-Type': 'application/octet-stream;tt-data=a',
          'log-encode-type': 'gzip', 'x-ss-dp': '8662', 'x-ss-req-ticket': String(now),
          'x-vc-bdturing-sdk-version': '4.0.3.cn', lc: '101', 'sdk-version': '2',
          'passport-sdk-version': '5051452', 'x-neptune': '-8|50:51:59:30:40:47:49:39',
          'x-ss-stub': crypto.createHash('md5').update(data).digest('hex').toUpperCase(),
        },
        body: data,
      });
      const json = await r.json();
      const device_id = String(json?.device_id_str || json?.device_id || json?.data?.device_id || '');
      const iid = String(json?.install_id_str || json?.install_id || json?.data?.install_id || '');
      if (!/^\d+$/.test(device_id) || !/^\d+$/.test(iid)) throw new Error('匿名设备注册失败');
      cachedDevice = { device_id, iid, cdid };
      return cachedDevice;
    })().finally(() => { pendingDevice = null; });
  }
  return pendingDevice;
}

export async function searchAppDev({ keyword = '', page = 1, search_id = '', passback = '', next_offset = '' }) {
  const kw = String(keyword || '').trim();
  if (!kw) throw new Error('请输入搜索关键词');
  const pg = Math.max(1, Math.min(50, Number(page) || 1));
  const identity = await getDeviceIdentity();
  const khronos = Math.floor(Date.now() / 1000), ticketBase = Date.now();
  const base = {
    ac: 'wifi', channel: 'update_64', aid: '8662', app_name: 'novelread',
    version_code: '72232', version_name: '7.2.2.32', device_platform: 'android', os: 'android',
    ssmix: 'a', device_type: '25053RT47C', device_brand: 'Redmi', language: 'zh', os_api: '36',
    os_version: '16', manifest_version_code: '72232', resolution: '1280*2772', dpi: '520',
    update_version_code: '72232', host_abi: 'arm64-v8a', dragon_device_type: 'phone', pv_player: '72232',
    compliance_status: '0', need_personal_recommend: '1', player_so_load: '1', is_android_pad_screen: '0',
    iid: identity.iid, device_id: identity.device_id, cdid: identity.cdid,
    query: kw.slice(0, 80), count: '20', tab_type: '11', bookshelf_search_plan: '4', use_correct: 'true', user_is_login: '0',
    ...(search_id ? { search_id } : {}),
    ...(passback ? { passback } : {}),
    offset: String(next_offset !== '' ? Number(next_offset) : (pg - 1) * 20),
  };
  let ticket = ticketBase, query = '';
  for (let n = 0; n < 128; n++) {
    ticket = ticketBase + n;
    query = pyEncode({ ...base, ts: String(khronos), _rticket: String(ticket) });
    if (branchOf(query, khronos) === 0) break;
  }
  const r = await fetch(`${SEARCH_API}?${query}`, {
    headers: {
      'User-Agent': SEARCH_UA, Accept: 'application/json; charset=utf-8,application/x-protobuf',
      'x-ss-req-ticket': String(ticket), 'x-tt-request-tag': 't=0;n=0', 'sdk-version': '2',
      'passport-sdk-version': '50561', 'x-xs-from-web': '0', 'x-khronos': String(khronos),
      'x-ladon': be32(khronos).toString('base64'), 'x-argus': le32(khronos).toString('base64'),
      'x-gorgon': xGorgon(query, khronos, Math.floor(Math.random() * 65536)),
      'x-helios': helios(khronos), 'x-medusa': buildMedusa(query, khronos, identity.device_id),
      'x-tt-store-region': 'cn', 'x-tt-store-region-src': 'did', 'x-tt-dt': '',
    },
  });
  const payload = await r.json();
  if (Number(payload?.code ?? 0) !== 0) throw new Error('App 搜索返回业务错误');
  const tabs = payload.search_tabs || payload.data?.search_tabs || [];
  const tab = tabs.find((t) => Number(t?.tab_type) === 11);
  if (!tab) return { success: true, keyword: kw, results: [], page: pg, has_more: false, cursor: null };
  const seen = new Set(), results = [];
  const isBareSeasonLabel = (s) => /^(?:第\s*)?[一二三四五六七八九十百零两\d]+\s*[季部期篇]$/.test(String(s || '').trim());
  const pushVideo = (video, highlightTitle = '', cellNameFallback = '') => {
    if (!video || typeof video !== 'object') return;
    const ct = Number(video.content_type ?? 1004);
    const album = ct === 1003 ? video.album_info || {} : {};
    const detail = video.video_detail && typeof video.video_detail === 'object' ? video.video_detail : {};
    if (ct === 1003 ? !(Number(album.episode_cnt) > 0) : !((ct === 1004 || ct === 1007) && (video.series_id || detail.series_id))) {
      return;
    }
    const sid = String(ct === 1003 ? album.album_id_str || album.album_id || video.series_id : video.series_id_str || video.series_id || detail.series_id);
    const fullTitle = cleanTitle(album.title || video.title || detail.series_title || '');
    const hlTitle = cleanTitle(highlightTitle || '');
    const title = (hlTitle && !(isBareSeasonLabel(hlTitle) && fullTitle) ? hlTitle : '') || fullTitle || cleanTitle(cellNameFallback || '');
    if (!sid || sid === '0' || !title || seen.has(sid)) return;
    seen.add(sid);
    const epCount = Number(album.episode_cnt ?? video.episode_cnt ?? video.episode_count ?? detail.episode_cnt ?? 0) || 0;
    results.push({
      series_id: sid,
      series_title: title,
      cover: normalizeCover(album.cover || video.cover || detail.series_cover || ''),
      episode_count: epCount,
      tags: [],
      episode_label: epCount > 0 ? `全${epCount}集` : (ct === 1007 ? '即将上线' : ''),
      rank: null,
      heat: String(album.heat_text || video.heat_text || ''),
      url: `https://hongguoduanju.com/detail?series_id=${sid}`,
    });
  };
  for (const cell of tab.data || []) {
    const video = (cell?.video_data || []).find((v) => {
      const ct = Number(v?.content_type ?? 1004);
      return ct === 1003 ? Number(v?.album_info?.episode_cnt) > 0 : (ct === 1004 || ct === 1007) && (v?.series_id || v?.video_detail?.series_id);
    });
    if (video) {
      pushVideo(video, cell?.search_high_light?.title?.text || '', cell?.cell_name || '');
    }
    if (cell?.lynx_data) {
      let ld = cell.lynx_data;
      if (typeof ld === 'string') {
        try {
          ld = JSON.parse(ld);
        } catch {
          ld = null;
        }
      }
      if (ld && Array.isArray(ld.cell_data)) {
        for (const sub of ld.cell_data) {
          const subHighlight = sub?.search_high_light?.title?.text || '';
          for (const v of sub?.video_data || []) {
            pushVideo(v, subHighlight, '');
          }
        }
      }
    }
  }
  const has_more = tab.has_more === true && pg < 50;
  return {
    success: true,
    keyword: kw,
    results,
    page: pg,
    has_more,
    cursor: {
      search_id: String(tab.search_id || ''),
      passback: String(tab.passback || ''),
      next_offset: tab.next_offset ?? null,
    },
  };
}
