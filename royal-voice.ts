// ROYAL فاز ۲ — Edge Function «royal». استقرار: supabase functions deploy royal --no-verify-jwt
// Secrets لازم: BOT_TOKEN, CRON_SECRET + (LK_API_KEY و LK_API_SECRET  یا  LIVEKIT_API_KEY و LIVEKIT_API_SECRET)
// اختیاری: LIVEKIT_URL (پیش‌فرض: همان آدرس داخل فرانت‌اند)
// اختیاری: OWNER_TG_ID (پیش‌فرض شناسه‌ی مالک), PAY_URL_TEMPLATE, PAY_WEBHOOK_SECRET
import { createClient } from "npm:@supabase/supabase-js@2";
import { AccessToken, RoomServiceClient } from "npm:livekit-server-sdk@2";
import { RtcTokenBuilder, RtcRole } from "npm:agora-token@2";
const E = (k: string) => Deno.env.get(k) || "";
const db = createClient(E("SUPABASE_URL"), E("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const OWNER = E("OWNER_TG_ID") || "8965125276";
const LK_KEY = () => E("LIVEKIT_API_KEY") || E("LK_API_KEY");
const LK_SECRET = () => E("LIVEKIT_API_SECRET") || E("LK_API_SECRET");
const LK_URL = () => E("LIVEKIT_URL") || E("LK_URL") || "wss://voicechat-hc37jwju.livekit.cloud";
const rs = () => new RoomServiceClient(LK_URL().replace(/^wss:/, "https:").replace(/^ws:/, "http:"), LK_KEY(), LK_SECRET());
const H = {
"Access-Control-Allow-Origin": "*",
"Access-Control-Allow-Methods": "POST, OPTIONS",
"Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info, x-webhook-secret, x-cron-secret",
"Access-Control-Max-Age": "86400",
"Content-Type": "application/json",
};
const out = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: H });
const bad = (e: string, s = 400) => out({ error: e }, s);
const enc = new TextEncoder();
async function hmac(k: string | ArrayBuffer, m: string) {
const key = await crypto.subtle.importKey("raw", typeof k === "string" ? enc.encode(k) : k, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
return crypto.subtle.sign("HMAC", key, enc.encode(m));
}
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
// اعتبارسنجی initData تلگرام طبق مستندات رسمی (HMAC با BOT_TOKEN)
async function tgVerify(initData: string): Promise<{
u?: {
id: number;
};
why?: string;
}> {
try {
if (!initData)
return { why: "no_init_data" };
if (!E("BOT_TOKEN"))
return { why: "no_bot_token" };
const p = new URLSearchParams(initData);
const hash = p.get("hash");
if (!hash)
return { why: "no_hash" };
p.delete("hash");
const dcs = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join("\n");
const h = hex(await hmac(await hmac("WebAppData", E("BOT_TOKEN")), dcs));
if (h !== hash)
return { why: "bad_hash" };
if (Date.now() / 1000 - Number(p.get("auth_date")) > 86400 * 3)
return { why: "expired" };
const u = JSON.parse(p.get("user") || "null");
return u && Number.isFinite(u.id) ? { u } : { why: "no_user" };
}
catch (_) {
return { why: "bad_init_data" };
}
}
const tgUser = async (s: string) => (await tgVerify(s)).u || null;
const log = (actor: number, action: string, target: number | null, detail: unknown) => db.from("royal_log").insert({ actor_tg: actor, action, target_tg: target, detail });
async function settings() {
const { data } = await db.from("royal_settings").select("*");
const m: any = { price: 0, currency: "تومان", duration_days: 30 };
(data || []).forEach((r: any) => (m[r.key] = r.value));
return m;
}
async function ent(tg: number) {
if (String(tg) === OWNER)
return { owner: true, sub_active: true, can_host: true, sub: { active: true, status: "owner", starts_at: null, ends_at: null, left_sec: null }, trial_used: 0, trial_limit: 0, trial_left: null };
await db.from("royal_users").upsert({ tg_id: tg }, { onConflict: "tg_id", ignoreDuplicates: true });
const [{ data: u }, { data: s }] = await Promise.all([db.from("royal_users").select("*").eq("tg_id", tg).single(), db.from("royal_subs").select("*").eq("tg_id", tg).maybeSingle()]);
const now = Date.now(), active = !!s && s.status === "active" && new Date(s.ends_at).getTime() > now;
const left = Math.max(0, u.trial_limit_sec - u.trial_used_sec);
return { owner: false, sub_active: active, can_host: active || left > 0, sub: { active, status: s?.status || "none", starts_at: s?.starts_at || null, ends_at: s?.ends_at || null, left_sec: active ? Math.floor((new Date(s.ends_at).getTime() - now) / 1000) : 0 }, trial_used: u.trial_used_sec, trial_limit: u.trial_limit_sec, trial_left: left };
}
const brief = (e: any) => e && { owner: e.owner, sub_active: e.sub_active, trial_left: e.trial_left };
// قانون تمدید: اگر اشتراک فعال است، مدت جدید به تاریخ پایان فعلی اضافه می‌شود
async function grant(tg: number, days: number, actor: number, action: string) {
const { data: s } = await db.from("royal_subs").select("*").eq("tg_id", tg).maybeSingle();
const now = new Date();
const act = !!s && s.status === "active" && new Date(s.ends_at) > now;
const ends = new Date((act ? new Date(s.ends_at) : now).getTime() + days * 86400000);
await db.from("royal_subs").upsert({ tg_id: tg, starts_at: act ? s.starts_at : now.toISOString(), ends_at: ends.toISOString(), status: "active", updated_at: now.toISOString() });
await log(actor, action, tg, { days, prev_end: s?.ends_at || null, new_end: ends.toISOString() });
return ends;
}
// شمارش سمت سرور: فقط وقتی میزبان واقعاً داخل اتاق LiveKit حضور دارد
async function meter(tg: number) {
const { data: s } = await db.from("royal_sessions").select("*").eq("tg_id", tg).maybeSingle();
if (!s || s.ended)
return { session: false } as any;
const e0 = await ent(tg), now = Date.now(), nowIso = new Date(now).toISOString();
const { data: c } = await db.from("royal_sessions").update({ last_metered: nowIso }).eq("tg_id", tg).eq("last_metered", s.last_metered).select();
if (!c?.length)
return { session: true, ent: e0, expired: false }; // درخواست هم‌زمان دیگری شمرده است
const delta = Math.max(0, Math.min(90, (now - new Date(s.last_metered).getTime()) / 1000));
let present = false;
try {
present = (await rs().listParticipants(s.room_id)).some((p: any) => p.identity === s.identity);
}
catch (err) {
present = !/not.?found|404/i.test(String((err as any)?.message || err));
console.error("listParticipants", String((err as any)?.message || err));
}
const patch: any = {};
if (present)
patch.last_present = nowIso;
else if (now - new Date(s.last_present).getTime() > 120000)
patch.ended = true;
let e: any = e0;
if (present && !e0.sub_active && !e0.owner) {
await db.rpc("royal_add_trial", { p_tg: tg, p_sec: Math.round(delta) });
e = await ent(tg);
}
let expired = false;
if (!e.can_host) {
expired = true;
patch.ended = true;
try {
await rs().deleteRoom(s.room_id);
}
catch (_) { }
await log(tg, "session_expired", tg, { room: s.room_id });
}
if (Object.keys(patch).length)
await db.from("royal_sessions").update(patch).eq("tg_id", tg);
return { session: true, ent: e, expired };
}
async function activateOrder(id: string, actor: number, ref: string | null) {
const { data: o } = await db.from("royal_orders").update({ status: "paid", paid_at: new Date().toISOString(), gateway_ref: ref }).eq("id", id).eq("status", "pending").select().maybeSingle();
if (!o)
return null;
await grant(o.tg_id, o.duration_days, actor, "order_paid");
return o;
}
// ---- نوشتن امن جدول‌های vc_* ----
async function vcAuthId(token: string): Promise<string | null> {
// اثبات مالکیت شناسه‌ی UUID: نشست پروژه‌ی احراز هویت
if (!token || !E("AUTH_URL") || !E("AUTH_KEY")) return null;
const r = await fetch(E("AUTH_URL") + "/auth/v1/user", { headers: { apikey: E("AUTH_KEY"), Authorization: "Bearer " + token } });
return r.ok ? ((await r.json()).id ?? null) : null;
}
async function vcOwns(tg: number, id: string, authId: string | null): Promise<boolean> {
if (!/^[\w-]{1,80}$/.test(id)) return false;
if (id === "tg" + tg) return true;
const [base, suffix] = id.split("_");
if (suffix && suffix !== String(tg)) return false;
const { data: own, error } = await db.from("vc_owners").select("tg_id").eq("id", id).maybeSingle();
if (error) throw error;
if (own) return String(own.tg_id) === String(tg);
let proven = !!authId && authId === base;
if (!proven) {
const { data: mem } = await db.from("royal_room_members").select("tg_id").eq("identity", id);
const seen = [...new Set((mem || []).filter((m: any) => m.tg_id).map((m: any) => String(m.tg_id)))];
if (seen.length) proven = seen.length === 1 && seen[0] === String(tg);
else {
const { data: old } = await db.from("vc_profiles").select("id").eq("id", id).maybeSingle();
proven = !old; // پروفایل قدیمیِ بدون مدرک مالکیت، خودکار تصاحب نمی‌شود
}
}
if (!proven) return false;
const { error: e2 } = await db.from("vc_owners").insert({ id, tg_id: tg });
return !e2;
}
async function vcWrite(tg: number, b: any): Promise<[unknown, number]> {
const d = b.data || {}, table = String(b.table), method = String(b.method);
const authId = await vcAuthId(String(b.authToken || ""));
const owns = (id: unknown) => vcOwns(tg, String(id || ""), authId);
const str = (v: unknown, n: number) => String(v ?? "").slice(0, n);
const no: [unknown, number] = [{ error: "forbidden" }, 403];
let res: any;
if (table === "vc_profiles" && method === "POST") {
if (!(await owns(d.id))) return no;
const row: any = { id: d.id, name: str(d.name, 40) };
const photo = String(d.photo || "");
if (photo.length > 200000 || (photo && !/^(data:image\/(jpeg|png|webp);base64,|https:\/\/)/.test(photo))) return [{ error: "bad_photo" }, 400];
if (photo) row.photo = photo; // عکس خالی، عکس قبلی را پاک نمی‌کند
res = await db.from(table).upsert(row);
} else if (table === "vc_requests" && method === "POST") {
if (!(await owns(d.from_id))) return no;
res = await db.from(table).insert({ from_id: d.from_id, to_id: str(d.to_id, 80) });
} else if (table === "vc_requests" && method === "PATCH") {
if (!(await owns(b.to_id)) || !["accepted", "rejected"].includes(d.status)) return no;
res = await db.from(table).update({ status: d.status }).eq("from_id", str(b.from_id, 80)).eq("to_id", b.to_id);
} else if (table === "vc_invites" && method === "POST") {
if (!(await owns(d.from_id))) return no;
res = await db.from(table).insert({ room: str(d.room, 100), from_id: d.from_id, from_name: str(d.from_name, 40), to_id: str(d.to_id, 80) });
} else if (table === "vc_themes" && method === "POST") {
if (!(await owns(d.uid))) return no;
res = await db.from(table).insert({ uid: d.uid, name: str(d.name, 40), theme: str(d.theme, 40) });
} else if (table === "vc_themes" && method === "PATCH") {
if (String(tg) !== OWNER || !["approved", "denied"].includes(d.status)) return no;
res = await db.from(table).update({ status: d.status }).eq("id", b.id);
} else return no;
if (res.error) return res.error.code === "23505" ? [{ error: "duplicate" }, 409] : [{ error: "db_error" }, 500];
return [{ ok: true }, 200];
}
// ---- ROYAL Voice Engine (Agora) ----
// Secret جدید: VOICE_KMS_KEY = ۳۲ بایت تصادفی به‌صورت base64
const GRACE_MS = 5 * 60000, TOKEN_SEC = 600;
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function kms() {
  const raw = unb64(E("VOICE_KMS_KEY"));
  if (raw.length !== 32) throw new Error("VOICE_KMS_KEY");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function seal(text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await kms(), enc.encode(text));
  return b64(iv) + "." + b64(new Uint8Array(data));
}
async function unseal(v: string) {
  const [iv, data] = v.split(".").map(unb64);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await kms(), data));
}
const newChannel = () => "r_" + hex(crypto.getRandomValues(new Uint8Array(16)).buffer);
// JWT کوتاه‌عمر برای کانال خصوصی اتاق (Secret: VOICE_JWT_SECRET)
async function busToken(claims: Record<string, unknown>, sec: number) {
  if (!E("VOICE_JWT_SECRET")) throw new Error("VOICE_JWT_SECRET");
  const url64 = (u: Uint8Array) => b64(u).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const part = (o: unknown) => url64(enc.encode(JSON.stringify(o)));
  const body = part({ alg: "HS256", typ: "JWT" }) + "." + part({ ...claims, role: "authenticated", exp: Math.floor(Date.now() / 1000) + sec });
  return body + "." + url64(new Uint8Array(await hmac(E("VOICE_JWT_SECRET"), body)));
}
async function agoraToken(p: any, channel: string, account: string, sec: number) {
  return RtcTokenBuilder.buildTokenWithUserAccount(p.app_id, await unseal(p.cert_enc), channel, account, RtcRole.PUBLISHER, sec, sec);
}
// ثانیه‌های مجاز توکن براساس اشتراک سازنده (با ۵ دقیقه مهلت)
async function hostSeconds(ownerTg: number): Promise<number> {
  if (String(ownerTg) === OWNER) return TOKEN_SEC;
  const { data: s } = await db.from("royal_subs").select("ends_at,status").eq("tg_id", ownerTg).maybeSingle();
  if (!s || !["active", "canceled"].includes(s.status)) return 0;
  return Math.max(0, Math.min(TOKEN_SEC, Math.floor((new Date(s.ends_at).getTime() + GRACE_MS - Date.now()) / 1000)));
}
async function voiceAdmin(a: string, b: any, actor: number): Promise<Response> {
  const id = String(b.id || "");
  if (a === "voice_list") {
    const { data, error } = await db.from("voice_projects").select("id,name,app_id,enabled,is_default,created_at").order("created_at");
    return error ? bad("db_error", 500) : out({ projects: data });
  }
  if (a === "voice_save") {
    const name = String(b.name || "").trim().slice(0, 40), appId = String(b.app_id || "").trim(), cert = String(b.certificate || "").trim();
    const hex32 = /^[0-9a-f]{32}$/i;
    if (!name || !hex32.test(appId) || (cert && !hex32.test(cert)) || (!id && !cert)) return bad("bad_params");
    const row: any = { name, app_id: appId, enabled: !!b.enabled };
    if (cert) row.cert_enc = await seal(cert);
    if (!row.enabled) row.is_default = false;
    const { error } = id ? await db.from("voice_projects").update(row).eq("id", id) : await db.from("voice_projects").insert(row);
    if (error) return bad(error.code === "23505" ? "duplicate" : "db_error", error.code === "23505" ? 409 : 500);
  } else if (a === "voice_delete") {
    const { error } = await db.from("voice_projects").delete().eq("id", id);
    if (error) return bad(error.code === "23503" ? "project_in_use" : "db_error", 409);
  } else {
    const { data: p } = await db.from("voice_projects").select("*").eq("id", id).maybeSingle();
    if (!p) return bad("not_found", 404);
    if (a === "voice_test") { // توکن ۲ دقیقه‌ای؛ اعتبار واقعی فقط با وصل‌شدن معلوم می‌شود
      const channel = "test_" + Date.now();
      return out({ app_id: p.app_id, channel, account: "owner-test", token: await agoraToken(p, channel, "owner-test", 120) });
    }
    if (a !== "voice_default") return bad("unknown_action", 404);
    if (!p.enabled) return bad("project_disabled", 409);
    await db.from("voice_projects").update({ is_default: false }).eq("is_default", true);
    const { error } = await db.from("voice_projects").update({ is_default: true }).eq("id", id);
    if (error) return bad("db_error", 500);
  }
  await log(actor, a, null, { id });
  return out({ ok: true });
}
Deno.serve(async (req) => {
if (req.method === "OPTIONS")
return new Response(null, { headers: H });
let b: any = {};
try {
b = await req.json();
}
catch (_) {
return bad("bad_json");
}
const a = String(b.action || "");
try {
if (a === "sweep") {
if (!E("CRON_SECRET") || req.headers.get("x-cron-secret") !== E("CRON_SECRET"))
return bad("forbidden", 403);
const { data } = await db.from("royal_sessions").select("tg_id").eq("ended", false);
for (const r of data || [])
await meter(r.tg_id);
return out({ ok: true, n: (data || []).length });
}
if (a === "webhook") { // اتصال درگاه واقعی در آینده: درگاه باید این را با secret صدا بزند (مبلغ را قبل از ارسال، در سمت درگاه/کد خودتان تأیید کنید)
if (!E("PAY_WEBHOOK_SECRET") || req.headers.get("x-webhook-secret") !== E("PAY_WEBHOOK_SECRET"))
return bad("forbidden", 403);
if (b.paid !== true)
return bad("not_paid");
const o = await activateOrder(String(b.order_id || ""), 0, String(b.ref || "").slice(0, 100));
return o ? out({ ok: true }) : bad("order_not_pending", 409);
}
if (a === "health") { // فقط true/false؛ مقدار هیچ secret برگردانده نمی‌شود. بعد از رفع مشکل می‌توانید این بلوک را حذف کنید
const probe = await db.from("royal_settings").select("key").limit(1);
return out({ ok: true, fn: "royal", env: { BOT_TOKEN: !!E("BOT_TOKEN"), LK_KEY: !!LK_KEY(), LK_SECRET: !!LK_SECRET(), LK_URL_custom: !!(E("LIVEKIT_URL") || E("LK_URL")), SERVICE_ROLE: !!E("SUPABASE_SERVICE_ROLE_KEY"), CRON_SECRET: !!E("CRON_SECRET") }, db: probe.error ? { ok: false, code: probe.error.code || "err" } : { ok: true } });
}
const v = await tgVerify(String(b.initData || ""));
const u = v.u || null;
if (a === "me") {
if (!u)
return out({ tg: false, reason: v.why, owner: false, can_host: false, settings: await settings() });
const e = await ent(u.id);
return out({ tg: true, owner: String(u.id) === OWNER, can_host: e.can_host, sub: e.sub, trial: { used: e.trial_used, limit: e.trial_limit, left: e.trial_left }, settings: await settings() });
}
if (a === "token") {
const room = String(b.room || ""), identity = String(b.identity || ""), name = String(b.name || "").slice(0, 40);
// شناسه تماس خصوصی از دو UUID تشکیل می‌شود و طول آن ۷۶ کاراکتر است.
if (!/^[\w-]{3,100}$/.test(room) || !/^[\w-]{1,60}$/.test(identity))
return bad("bad_params");
const dm = room.startsWith("dm-"), nowIso = new Date().toISOString();
let { data: row } = await db.from("royal_rooms").select("*").eq("room_id", room).maybeSingle();
const { data: mem } = await db.from("royal_room_members").select("tg_id").eq("room_id", room).eq("identity", identity).maybeSingle();
if (mem?.tg_id && (!u || String(mem.tg_id) !== String(u.id)))
return bad("identity_taken", 403);
const wantHost = !!b.host, isOwn = !!u && !!row && String(row.owner_tg) === String(u.id);
let role = "member", hosting = false, e: any = null;
// در تماس خصوصی ویژه، نفر دوم مالکیت اتاق را نمی‌گیرد
if ((wantHost && !(dm && row?.voice_provider === "agora" && !isOwn)) || (isOwn && !dm)) {
if (!u) {
if (wantHost)
return bad("tg_required", 401);
}
else {
e = await ent(u.id);
if (!e.can_host) {
if (wantHost)
return bad("trial_over", 402);
}
else {
if (!row) {
const extra: any = {};
if (b.special === true) {
if (!e.owner && !e.sub_active)
return bad("sub_required", 402);
const { data: p } = await db.from("voice_projects").select("id").eq("is_default", true).eq("enabled", true).maybeSingle();
if (!p)
return bad("no_voice_project", 409);
Object.assign(extra, { voice_provider: "agora", voice_project_id: p.id, voice_channel: newChannel() });
}
await db.from("royal_rooms").insert({ room_id: room, owner_tg: u.id, kind: dm ? "dm" : "room", ...extra });
row = (await db.from("royal_rooms").select("*").eq("room_id", room).single()).data;
}
if (String(row.owner_tg) !== String(u.id)) {
let empty = false;
if (dm) {
try {
empty = (await rs().listParticipants(room)).length === 0;
}
catch (_) {
empty = true;
}
}
if (!empty)
return bad("not_room_owner", 403);
await db.from("royal_rooms").update({ owner_tg: u.id }).eq("room_id", room);
await db.from("royal_room_admins").delete().eq("room_id", room);
}
hosting = true;
role = dm ? "member" : "owner";
if (row.voice_provider !== "agora")
await db.from("royal_sessions").upsert({ tg_id: u.id, room_id: room, identity, kind: dm ? "dm" : "room", started_at: nowIso, last_metered: nowIso, last_present: nowIso, ended: false });
}
}
}
if (!row)
return bad("room_not_found", 404);
if (role === "member" && u && !dm && String(row.owner_tg) !== String(u.id)) {
const { data: ad } = await db.from("royal_room_admins").select("tg_id").eq("room_id", room).eq("tg_id", u.id).maybeSingle();
if (ad)
role = "admin";
}
if (row.voice_provider === "agora") {
if (!u)
return bad("tg_required", 401);
const authId = await vcAuthId(String(b.authToken || ""));
if (!(await vcOwns(u.id, identity, authId)))
return bad("identity_not_proven", 403);
if (dm && !room.includes(identity.split("_")[0]))
return bad("not_a_member", 403);
const { data: ban } = await db.from("royal_room_bans").select("tg_id").eq("room_id", room).eq("tg_id", u.id).maybeSingle();
if (ban)
return bad("banned", 403);
const { data: p } = await db.from("voice_projects").select("*").eq("id", row.voice_project_id).eq("enabled", true).maybeSingle();
if (!p)
return bad("project_disabled", 409);
const sec = await hostSeconds(row.owner_tg);
if (!sec)
return bad("host_sub_expired", 402);
await db.from("royal_room_members").upsert({ room_id: room, identity, tg_id: u.id, seen_at: nowIso });
return out({ provider: "agora", app_id: p.app_id, channel: row.voice_channel, account: identity, token: await agoraToken(p, row.voice_channel, identity, sec), expires_in: sec, bus_topic: "room:" + row.voice_channel, bus_token: await busToken({ identity, tg_id: u.id, room_id: room, room_role: role, room_topic: "room:" + row.voice_channel }, sec), role, hosting, ent: brief(e) });
}
if (!LK_KEY() || !LK_SECRET())
return bad("livekit_secrets_missing", 500);
await db.from("royal_room_members").upsert({ room_id: room, identity, tg_id: u?.id ?? null, seen_at: nowIso });
const at = new AccessToken(LK_KEY(), LK_SECRET(), { identity, name, ttl: "6h", metadata: JSON.stringify({ role }) });
at.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });
return out({ token: await at.toJwt(), role, hosting, ent: brief(e) });
}
if (!u)
return bad("tg_required", 401);
if (a === "vc_write") { const [body, st] = await vcWrite(u.id, b); return out(body, st); }
if (a === "beat") {
const r = await meter(u.id);
return out(r.session ? { ok: true, session: true, expired: r.expired, ent: brief(r.ent) } : { ok: true, session: false });
}
if (a === "stop") {
await meter(u.id);
await db.from("royal_sessions").update({ ended: true }).eq("tg_id", u.id);
return out({ ok: true });
}
if (a === "order_create") {
const { count } = await db.from("royal_orders").select("id", { count: "exact", head: true }).eq("tg_id", u.id).eq("status", "pending");
if ((count || 0) >= 5)
return bad("too_many_pending", 429);
const st = await settings();
if (!(Number(st.price) > 0))
return bad("price_not_set", 409);
const { data: o } = await db.from("royal_orders").insert({ tg_id: u.id, amount: st.price, duration_days: st.duration_days }).select().single();
const tpl = E("PAY_URL_TEMPLATE");
return out({ order_id: o.id, pay_url: tpl ? tpl.replace("{order}", o.id).replace("{amount}", String(st.price)) : null, settings: st });
}
if (a === "room_admin") {
const room = String(b.room || ""), identity = String(b.identity || ""), op = b.op === "add" ? "add" : b.op === "remove" ? "remove" : "";
const { data: row } = await db.from("royal_rooms").select("*").eq("room_id", room).maybeSingle();
if (!op || !row || row.kind === "dm" || String(row.owner_tg) !== String(u.id))
return bad("forbidden", 403);
const { data: m } = await db.from("royal_room_members").select("tg_id").eq("room_id", room).eq("identity", identity).maybeSingle();
if (!m?.tg_id)
return bad("target_not_verified", 404);
if (String(m.tg_id) === String(u.id))
return bad("bad_target");
if (op === "add")
await db.from("royal_room_admins").upsert({ room_id: room, tg_id: m.tg_id });
else
await db.from("royal_room_admins").delete().eq("room_id", room).eq("tg_id", m.tg_id);
try {
await rs().updateParticipant(room, identity, JSON.stringify({ role: op === "add" ? "admin" : "member" }));
}
catch (_) { }
return out({ ok: true });
}
if (a.startsWith("voice_"))
return String(u.id) === OWNER ? await voiceAdmin(a, b, u.id) : bad("forbidden", 403);
if (a.startsWith("adm_")) { // فقط مالک اصلی با شناسه‌ی عددی اعتبارسنجی‌شده
if (String(u.id) !== OWNER)
return bad("forbidden", 403);
const tg = Number(b.tg);
if (a === "adm_init") {
const { data: orders } = await db.from("royal_orders").select("*").eq("status", "pending").order("created_at", { ascending: false }).limit(20);
const { data: lg } = await db.from("royal_log").select("*").order("id", { ascending: false }).limit(15);
return out({ settings: await settings(), orders, log: lg });
}
if (a === "adm_settings") {
const price = Number(b.price), days = Math.floor(Number(b.duration_days)), cur = String(b.currency || "").slice(0, 12);
if (!(price >= 0) || !(days >= 1 && days <= 3650) || !cur)
return bad("bad_params");
await db.from("royal_settings").upsert([{ key: "price", value: price }, { key: "duration_days", value: days }, { key: "currency", value: cur }]);
await log(u.id, "settings", null, { price, days, cur });
return out({ ok: true });
}
if (a === "adm_confirm") {
const o = await activateOrder(String(b.order_id || ""), u.id, "manual");
return o ? out({ ok: true }) : bad("order_not_pending", 409);
}
if (!/^\d{3,15}$/.test(String(b.tg || "")))
return bad("bad_tg");
if (a === "adm_user") {
const e = await ent(tg);
return out({ tg, sub: e.sub, trial: { used: e.trial_used, limit: e.trial_limit, left: e.trial_left }, owner: e.owner });
}
if (a === "adm_grant") {
let dd = 0, lbl = "";
if (b.days != null) {
dd = Math.floor(Number(b.days));
lbl = "grant_" + dd + "d";
}
else {
const mo = Number(b.months);
if (![1, 2, 3].includes(mo))
return bad("bad_months");
dd = mo * 30;
lbl = "grant_" + mo + "m";
}
if (!(dd >= 1 && dd <= 3650))
return bad("bad_days");
const ends = await grant(tg, dd, u.id, lbl);
return out({ ok: true, ends_at: ends.toISOString() });
}
if (a === "adm_cancel") {
await db.from("royal_subs").update({ status: "canceled", ends_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("tg_id", tg);
await log(u.id, "cancel", tg, {});
return out({ ok: true });
}
}
return bad("unknown_action", 404);
}
catch (e) {
console.error("royal", a, e);
return bad("server_error", 500);
}
});
