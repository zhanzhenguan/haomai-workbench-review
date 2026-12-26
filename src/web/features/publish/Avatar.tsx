import {AppearanceSetting} from '../motion/appearance';
import {MotionSetting} from '../motion/motion-preference';
import {GroupLibrarySetting,LibrarySetting} from '../workspace/library';
import { useEffect, useRef, useState } from "react";
import type { CurrentUser } from "../../../shared/schema";
import { api, privateMedia } from "../../utils/api";
import {webStyleNonce} from "../../utils/web-style-nonce";
import css from "../../styles/publish/Avatar.css?inline";

type AvatarUser = Pick<CurrentUser, "id" | "name"> & { avatarAt?: number };
const palette = ["#825442", "#3E6C65", "#53658B", "#775A83", "#866224", "#426B86", "#87606C", "#606B43"];
export function avatarColor(id: string) {
  let hash = 0;
  for (const char of id) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
  return palette[hash % palette.length];
}
export const avatarInitial = (name: string) => (Array.from(name.trim())[0] || "我").toLocaleUpperCase();
function changed(user: AvatarUser, at: number) {
  user.avatarAt = at;
  window.dispatchEvent(new CustomEvent("haomai-avatar-changed", { detail: user.id }));
}
export function useAvatarMedia(user?: AvatarUser) {
  const [, render] = useState(0), [source, setSource] = useState({ key: "", url: "" });
  useEffect(() => {
    const refresh = (event: Event) => { if ((event as CustomEvent).detail === user?.id) render(n => n + 1); };
    window.addEventListener("haomai-avatar-changed", refresh);
    return () => window.removeEventListener("haomai-avatar-changed", refresh);
  }, [user?.id]);
  const at = user?.avatarAt || 0, key = at && user ? `/api/avatars/${encodeURIComponent(user.id)}?v=${at}` : "";
  useEffect(() => {
    let active = true;
    if (key) void privateMedia(key).then(url => { if (active) setSource({ key, url }); }).catch(() => { if (active) setSource({ key, url: "" }); });
    return () => { active = false; };
  }, [key]);
  return { at, src: source.key === key ? source.url : "" };
}
export function Avatar({ user, size = 28, imageUrl, avatarCropped=true }: { user?: AvatarUser; size?: number; imageUrl?:string; avatarCropped?:boolean }) {
  const { src } = useAvatarMedia(user), [failed, setFailed] = useState("");
  const [portrait,setPortrait]=useState(''),[split,setSplit]=useState(false);
  useEffect(()=>{let live=true;setPortrait('');setSplit(false);if(imageUrl)void privateMedia(imageUrl).then(url=>{if(live)setPortrait(url);}).catch(()=>{});return()=>{live=false;};},[imageUrl]);
  const source=imageUrl?portrait:src;
  return <><style nonce={webStyleNonce}>{css}</style><span className="person-avatar" data-avatar-user={user?.id || ""} style={{ position:'relative',width: size, height: size, fontSize: Math.max(13, Math.round(size * .42)), backgroundColor: avatarColor(user?.id || "") }}>
    {source && failed !== source ? <img src={source} alt={(user?.name || "我的") + "的头像"} style={split?{position:'absolute',left:0,top:0,width:'200%',height:'100%',maxWidth:'none',borderRadius:0,objectPosition:'left top'}:undefined} onLoad={e=>setSplit(!avatarCropped&&e.currentTarget.naturalWidth>=e.currentTarget.naturalHeight*.9)} onError={() => setFailed(source)} /> : <span aria-label={(user?.name || "我的") + "的名字首字"}>{avatarInitial(user?.name || "我")}</span>}
  </span></>;
}
async function photoFile(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw Error("选一张 JPG、PNG 或 WebP 照片");
  if (file.size > 20 * 1024 * 1024) throw Error("照片太大了，请选一张 20MB 以内的照片");
  const url = URL.createObjectURL(file), image = new Image();
  try {
    image.src = url;
    await image.decode().catch(() => { throw Error("照片打不开，请换一张"); });
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const context = canvas.getContext("2d");
    if (!context || !image.naturalWidth || !image.naturalHeight) throw Error("这次没能处理照片，请再试一次");
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    context.fillStyle = "#fff";
    context.fillRect(0, 0, 256, 256);
    context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(Error("照片没处理好，请换一张")), "image/jpeg", .85));
    if (blob.size > 256 * 1024) throw Error("头像太大了，最多 256KB，请换一张照片");
    return new File([blob], "avatar.jpg", { type: "image/jpeg" });
  } finally { URL.revokeObjectURL(url); }
}
export function AvatarEditor({ user, say }: { user: AvatarUser & Partial<Pick<CurrentUser, "role" | "groupId">>; say: (message: string) => void }) {
  const input = useRef<HTMLInputElement>(null), busy = useRef(false), [working, setWorking] = useState(false), [error, setError] = useState("");
  const { at } = useAvatarMedia(user);
  const run = async (action: () => Promise<{ avatarAt: number }>) => {
    if (busy.current) return;
    busy.current = true; setWorking(true); setError("");
    try { const result = await action(); changed(user, result.avatarAt); say("头像换好了"); }
    catch (e) { setError((e as Error).message); }
    finally { busy.current = false; setWorking(false); }
  };
  return <><section className="avatar-editor" aria-label="我的头像">
    <Avatar user={user} size={64} />
    <div className="avatar-actions"><button className="bs sm" type="button" disabled={working} onClick={() => input.current?.click()}>{working ? "正在换照片…" : "换照片"}</button>
      {!!at && <button className="link sm" type="button" disabled={working} onClick={() => void run(() => api("/me/avatar", { method: "DELETE" }))}>用名字首字</button>}
    </div>
    <input ref={input} hidden type="file" accept="image/jpeg,image/png,image/webp" aria-label="选择头像照片" onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void run(async () => api("/me/avatar", { method: "PUT", file: await photoFile(file) })); }} />
    {error && <p className="err" role="alert">{error}</p>}
  </section><AppearanceSetting say={say}/><MotionSetting say={say}/>
    {user.role === "member" && <LibrarySetting say={say}/>}
    {user.role === "leader" && <GroupLibrarySetting groupId={user.groupId ?? null} say={say}/>}
  </>;
}
