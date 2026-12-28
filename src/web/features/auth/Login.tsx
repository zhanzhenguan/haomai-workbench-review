import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { LoginView } from "../../generated/LoginView";
import {
  api,
  clockParts,
  dateText,
  HttpError,
  type LoginResult,
  loginRequest,
  acceptNativeSession,
  logoutRequest,
} from "../../utils/api";
import { useClock } from "../../components/ui";
import { buttonFeedback } from "../motion/motion-feedback";
import { LoginBars } from "./LoginDoor";
import { useLoginDownload } from "./LoginDownload";
import { roleLabels } from "../../../shared/core/role-labels";
import type { CurrentUser } from "../../../shared/schema";

export function loginDestinationText(user: CurrentUser) {
  return user.role !== 'member' ? '正在进总览' : user.teamLead ? '正在进管理' : '正在进工作台';
}

function LoginCopy({before, after, delay, distance = 10}: {before: string; after: string; delay: number; distance?: number}) {
  const style = {'--login-copy-delay':delay+'ms', '--login-copy-distance':distance+'px'} as CSSProperties;
  return <span className="login-copy" style={style}>
    <span className="login-copy-old" aria-hidden="true">{before}</span>
    <span className="login-copy-new">{after}</span>
  </span>;
}

function LoginChecked() {
  return <><span className="login-checked" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 12 4 4 10-10"/></svg></span>登录好了<i className="login-enter-sweep" aria-hidden="true"/></>;
}

export function LoginPage({
  theme, onLogin, onCancel, opening,
}: {
  theme: string;
  onLogin: (user: CurrentUser, card: HTMLElement | null) => boolean;
  onCancel: () => boolean;
  opening: boolean;
}) {
  const download = useLoginDownload();
  const date = useClock(),
    [phone, setPhone] = useState(""),
    [pw, setPw] = useState(""),
    [showPw, setShowPw] = useState(false),
    [keep, setKeep] = useState(true);
  const [step, setStep] = useState<"form" | "first" | "locked">("form"),
    [checking, setChecking] = useState(false),
    [logoConnection, setLogoConnection] = useState(''),
    [err, setErr] = useState(""),
    [errField, setErrField] = useState("");
  const [np1, setNp1] = useState(""),
    [np2, setNp2] = useState(""),
    [npErr, setNpErr] = useState(""),
    [npField, setNpField] = useState(""),
    [lockedUntil, setLockedUntil] = useState(0),
    [toast, setToast] = useState(""),
    [user, setUser] = useState<CurrentUser>(),
    [welcomeHeight, setWelcomeHeight] = useState<number>();
  const busy = useRef(false), gateRef = useRef<HTMLDivElement>(null), formRef = useRef<HTMLFormElement>(null);
  const welcoming = welcomeHeight !== undefined;
  useLayoutEffect(() => {
    if (formRef.current) formRef.current.inert = welcoming;
  }, [welcoming, step]);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(
    () => () => {
      clearTimeout(toastTimer.current);
    },
    [],
  );
  useEffect(() => {
    if (step === "locked" && date.getTime() >= lockedUntil) {
      setStep("form");
      setErr("");
    }
  }, [date, lockedUntil, step]);
  const say = (text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2600);
  };
  const done = (who: CurrentUser) => {
    const card = gateRef.current;
    const height = card?.getBoundingClientRect().height;
    setUser(who);
    if (onLogin(who, card) && height !== undefined) setWelcomeHeight(height);
    setPw("");
    setNp1("");
    setNp2("");
  };
  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (busy.current || welcoming) return;
    const d = phone.replace(/\s/g, "");
    if (!/^1\d{10}$/.test(d)) {
      setErr("手机号是 11 位数字，再看一眼");
      setErrField("phone");
      return;
    }
    if (!pw) {
      setErr("还没填密码");
      setErrField("pw");
      return;
    }
    busy.current = true;
    setChecking(true);
    setLogoConnection('');
    setErr("");
    setErrField("");
    try {
      const result = await loginRequest(d, pw, keep);
      setUser(result.user);
      if (result.mustChangePassword) {
        setStep("first");
        setShowPw(false);
      } else done(result.user);
    } catch (error) {
      const e = error as HttpError;
      setLogoConnection(e.code==='NETWORK'?'offline':'');
      if (e.code === "LOCKED") {
        setLockedUntil(Number(e.data.lockedUntil) || Date.now() + 900000);
        setStep("locked");
        setPw("");
      } else {
        setErr(e.message);
        setErrField(e.code === "INVALID_CREDENTIALS" ? "pw" : "");
        setPw("");
      }
    } finally {
      busy.current = false;
      setChecking(false);
    }
  };
  const saveNew = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (busy.current || welcoming) return;
    if (np1.length < 8) {
      setNpErr("新密码至少 8 位");
      setNpField("np1");
      return;
    }
    if (np1 === pw) {
      setNpErr("不能跟初始密码一样");
      setNpField("np1");
      return;
    }
    if (np1 !== np2) {
      setNpErr("两次输的不一样");
      setNpField("np2");
      return;
    }
    busy.current = true;
    setChecking(true);
    setLogoConnection('');
    try {
      const result = await api<LoginResult>("/auth/password", {
        method: "POST",
        body: { currentPassword: pw, newPassword: np1, confirmPassword: np2 },
      });
      await acceptNativeSession(result, keep);
      done(result.user);
      setNpErr("");
      say("密码改好了");
    } catch (error) {
      setLogoConnection((error as HttpError).code==='NETWORK'?'offline':'');
      setNpErr((error as Error).message);
      setNpField("np1");
    } finally {
      busy.current = false;
      setChecking(false);
    }
  };
  const reset = async () => {
    if (busy.current || !onCancel()) return;
    busy.current = true;
    try {
      await buttonFeedback(() => logoutRequest());
    } catch (e) {
      if ((e as HttpError).status !== 401) {
        say((e as Error).message);
        return;
      }
    } finally {
      busy.current = false;
    }
    setWelcomeHeight(undefined);
    setStep("form");
    setLogoConnection('');
    setPw("");
    setUser(undefined);
    setErr("");
    setErrField("");
    setNp1("");
    setNp2("");
    setNpErr("");
    setNpField("");
  };
  const [hh, mm] = clockParts(date);
  const working = checking || welcoming;
  const title = {
    form: "用手机号登录",
    first: "改个自己的密码",
    locked: "先歇一会儿",
  }[step];
  let sub = {
    form: "账号是组长或管理员给你建的",
    first: "换成只有你自己知道的，以后都用它",
    locked: "连续输错时，请稍等再试",
  }[step];
  if (step === "form" && err && errField !== "pw") sub = err;
  if (step === "first" && npErr) sub = npErr;
  const destinationText = user ? loginDestinationText(user) : "正在进工作台";
  const swap = (before: string, after: string, delay: number, distance?: number) =>
    welcoming ? <LoginCopy before={before} after={after} delay={delay} distance={distance}/> : before;
  const head = {form:"登录", first:"第一次登录", locked:"登录"}[step];
  const tag = {form:"好麦和网页通用", first:"初始密码只能用一次", locked:"锁住了"}[step];
  const enter = (label: string) => welcoming ? <LoginChecked/> : checking ? <><LoginBars/>正在核对…</> : label;
  const v = {
    logoPet:{scope:user?.id,connection:logoConnection,error:!!(err||npErr)||step==='locked',working},
    ...download,
    gateRef, formRef, opening, gateHeight: welcoming ? welcomeHeight+'px' : undefined,
    pmPasswordState:errField==='pw'&&err?'failed':'',pmPasswordClass:errField==='pw'&&err?'pm-login-error':'',pmPasswordError:errField==='pw'?err:'',
    themeClass: "hb" + (theme === "dark" ? " theme-dark" : ""),
    dateText: dateText(date),
    hh,
    mm,
    logoCls: working ? "busy" : "",
    rotCls: working ? "fast" : "",
    noop: () => {},
    bars: [96, 162, 236, 172, 304, 212, 128, 268, 188, 108, 226, 146].map(
      (h, k) => ({
        h,
        half: h / 2,
        x: -176 + k * 32,
        z: k % 2 === 0 ? 20 : -20,
        d: k * 140,
        cls: k === 4 ? "g" : "",
      }),
    ),
    figText: swap("提交 → 正在做 → 可以发 → 已发", destinationText+"…",260),
    gHead: swap(head,"登录好了",150),
    gTag: swap(tag,keep?"这台电脑记住 30 天":"这次不记住",190),
    gTitle: swap(title,"欢迎回来，"+(user?.name||""),230,14),
    gSub: swap(sub,keep?"好麦会记住你，下次打开直接进":"没勾记住，关掉浏览器就要重新登录",290),
    gSubCls:
      (step === "form" && err && errField !== "pw") || (step === "first" && npErr) ? "warn" : "",
    isForm: step === "form",
    isFirst: step === "first",
    isLocked: step === "locked",
    isDone: welcoming,
    phone,
    pw,
    phoneCls: errField === "phone" ? "bad" : "",
    pwCls: errField === "pw" ? "bad" : "",
    setPhone: (ev: React.ChangeEvent<HTMLInputElement>) => {
      setPhone(ev.target.value);
      if (errField === "phone") {
        setErr("");
        setErrField("");
      }
    },
    setPw: (ev: React.ChangeEvent<HTMLInputElement>) => {
      setPw(ev.target.value);
      if (errField === "pw") {
        setErr("");
        setErrField("");
      }
    },
    pwType: showPw ? "text" : "password",
    npType: showPw ? "text" : "password",
    showPw,
    eyeText: showPw ? "藏起来" : "显示",
    toggleEye: () => setShowPw(!showPw),
    keep,
    keepCls: keep ? "" : "off",
    toggleKeep: () => setKeep(!keep),
    checking, formLocked: checking || welcoming,
    enterContent: enter("登录"),
    passwordEnterContent: enter("改好，进去"),
    enterCls: checking ? "off" : "",
    submit,
    np1,
    np2,
    np1Cls: npField === "np1" ? "bad" : "",
    np2Cls: npField === "np2" ? "bad" : "",
    setNp1: (ev: React.ChangeEvent<HTMLInputElement>) => {
      setNp1(ev.target.value);
      setNpErr("");
      setNpField("");
    },
    setNp2: (ev: React.ChangeEvent<HTMLInputElement>) => {
      setNp2(ev.target.value);
      setNpErr("");
      setNpField("");
    },
    saveNew,
    lockMin: String(
      Math.max(1, Math.ceil((lockedUntil - date.getTime()) / 60000)),
    ),
    reset,
    avatarUser: user,
    userName: user?.name,
    userRole: user
      ? (user.groupName ? user.groupName + " · " : "") + roleLabels[user.role]
      : "",
    destinationText,
    hasToast: !!toast,
    toast,
  };
  return <LoginView v={v} />;
}
