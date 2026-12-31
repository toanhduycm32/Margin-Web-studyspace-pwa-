"use client";

import { vietnameseMessage } from "@/lib/shared/messages";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, checkConnection, sessionLostEvent, downloadRuntime, enableJournal, journeyChoices, linkImport, observe } from "@/lib/client/api";
import { uploadDevicePdf } from "@/lib/client/device-pdf";
import { isPickerGrant, openPdfPicker } from "@/lib/client/picker";
import type { LibraryItem } from "@/lib/shared/types";

import { importQueue, reconcileImport } from "@/lib/client/library-import";

type AuthState = "loading" | "setup" | "signed-out" | "signed-in";

function missingPicker(missing: string[]) {
  return missing.includes("NEXT_PUBLIC_GOOGLE_PICKER_API_KEY") || missing.includes("NEXT_PUBLIC_GOOGLE_APP_ID");
}

function uniqueFiles(items:LibraryItem[]) {
  const files=new Map<string,LibraryItem>();
  for(const item of items) if(!files.has(item.sourceId))files.set(item.sourceId,item);
  return [...files.values()];
}
export default function Home() {
  const router = useRouter();
  const [journeys,setJourneys]=useState<string[]>([]);
  const [journal, setJournal] = useState(false);
  const [auth, setAuth] = useState<AuthState>("loading");
  const [email, setEmail] = useState("");
  const [missing, setMissing] = useState<string[]>([]);
  const [documents, setDocuments] = useState<LibraryItem[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [choose,setChoose]=useState<((input:File|"picker")=>void)|null>(null);
  function selectDevice(turn:AbortController){
    return new Promise<File|"picker"|null>(resolve=>{
      function done(value:File|"picker"|null){
        turn.signal.removeEventListener("abort",cancel);
        setChoose(null);
        resolve(value);
      }
      function cancel(){done(null)}
      turn.signal.addEventListener("abort",cancel,{once:true});
      if (turn.signal.aborted) cancel();
      else setChoose(()=>done);
    });
  }
  const active = useRef<AbortController | null>(null);
  const connection = useRef("");
  const cursors=useRef(new Set<string>());
  const [incomplete,setIncomplete]=useState(false);
  const stop=()=>{
    active.current?.abort();
    active.current=null;
    setBusy("");
  };
  const guard=async(turn:AbortController)=>{
    turn.signal.throwIfAborted();
    if(active.current!==turn) throw Error();
    await checkConnection(connection.current);
    turn.signal.throwIfAborted();
    if(active.current!==turn) throw Error();
  };
  const resetList=(items:LibraryItem[],next:string|null)=>{
    cursors.current.clear();
    setIncomplete(false);
    setDocuments(uniqueFiles(items)); setNextPageToken(next);
  };
  const [pending, setPending] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    const lost=()=>{
      cancelled=true;
      stop(); connection.current="";
      setPending([]); setJourneys([]); setJournal(false); setDocuments([]); setEmail("");
      setNotice("");setAuth("signed-out"); setError("Phiên Google đã thay đổi. Hãy kết nối lại.");
    };
    const refresh=()=>{ if(connection.current)void checkConnection(connection.current).catch(()=>{}); };
    window.addEventListener(sessionLostEvent,lost);
    window.addEventListener("focus",refresh);
    window.addEventListener("pageshow",refresh);
    async function load() {
      try {
        const config = await api<{ missing: string[]; journal?:boolean; worker?: string }>("/api/config");
        if (cancelled) return;
        setJournal(!!config.journal);
        setMissing(config.missing);
        const required = config.missing.filter((name) => ![
          "NVIDIA_API_KEY", "NEXT_PUBLIC_GOOGLE_PICKER_API_KEY", "NEXT_PUBLIC_GOOGLE_APP_ID",
        ].includes(name));
        if (required.length) { setAuth("setup"); return; }
        const me = await api<{ email: string; connectedAt: string }>("/api/auth/me");
        if (cancelled) return;
        connection.current = JSON.stringify([me.email, me.connectedAt]);
        if(config.journal)await enableJournal(connection.current).catch(()=>setJournal(false));
        if(cancelled)return;
        await checkConnection(connection.current);
        if(cancelled)return;
        setPending(importQueue(connection.current).read());
        setEmail(me.email); setAuth("signed-in");
        const library = await api<{ documents: LibraryItem[]; nextPageToken: string | null }>("/api/library");
        if (!cancelled) {
          resetList(library.documents,library.nextPageToken);
          if (new URLSearchParams(window.location.search).get("auth") === "picker") {
            window.history.replaceState({}, "", window.location.pathname);
            let upload = false;
            try { upload = sessionStorage.getItem("margin:picker") === "upload"; sessionStorage.removeItem("margin:picker"); } catch {}
            if (!missingPicker(config.missing)) await pickPdf(upload ? "upload" : "drive", true);
          }
        }
      } catch (caught) {
        if (!cancelled) {
          if (caught instanceof ApiError && caught.status === 401) setAuth("signed-out");
          else { setAuth((current) => current === "signed-in" ? current : "signed-out"); setError(caught instanceof Error ? caught.message : "Could not open the library."); }
        }
      }
    }
    void load();
    const outcome = new URLSearchParams(window.location.search).get("auth");
    if (outcome && outcome !== "picker") {
      setNotice(outcome === "connected" ? "Đã kết nối Google Drive của bạn." : outcome === "not-authorized" ?
        "Tài khoản này chưa được cấp quyền dùng Margin. Hãy liên hệ người quản lý ứng dụng." :
        outcome === "picker-failed" ? "Chưa mở được trình chọn PDF. Hãy thử lại với tài khoản đang đăng nhập trong Margin." :
        "Chưa kết nối được Google. Kiểm tra tài khoản và thử lại.");
      window.history.replaceState({}, "", window.location.pathname);
    }
    return () => { cancelled = true; active.current?.abort(); active.current = null;
      connection.current="";
      window.removeEventListener(sessionLostEvent,lost);
      window.removeEventListener("focus",refresh);
      window.removeEventListener("pageshow",refresh);
    };
  }, []);

  async function connect() {
    setBusy("connect"); setError("");
    try {
      const result = await api<{ url: string }>("/api/auth/start", { method: "POST" });
      window.location.assign(result.url);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not connect Google."); setBusy(""); }
  }

  async function disconnect() {
    if (!window.confirm("Ngắt kết nối tài khoản này khỏi Margin? PDF và học liệu vẫn được giữ trong Drive.")) return;
    setBusy("disconnect"); setError("");
    try {
      const queue=importQueue(connection.current);
      await api("/api/auth/disconnect", { method: "POST" });
      queue.save([]); setPending([]);setError("");
      setAuth("signed-out"); setDocuments([]); setEmail(""); setNotice("Đã ngắt kết nối tài khoản Google.");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not disconnect Google."); }
    finally { setBusy(""); }
  }

  async function loadMore() {
    if (!nextPageToken || active.current) return;
    const turn=active.current=new AbortController();
    setBusy("more"); setError("");
    let cursor:string|null=nextPageToken;
    try {
      do {
        if (cursors.current.has(cursor)) {
          setIncomplete(true); setNextPageToken(null);
          throw Error("Drive lặp lại trang. Hãy tải lại để kiểm tra phần còn thiếu.");
        }
        const result:{documents:LibraryItem[];nextPageToken:string|null}=await api(
          "/api/library?pageToken="+encodeURIComponent(cursor),{signal:turn.signal});
        await guard(turn);
        cursors.current.add(cursor);
        setDocuments(items=>uniqueFiles([...items,...result.documents]));
        cursor=result.nextPageToken;
        setNextPageToken(cursor);
      } while(search.trim() && cursor);
    } catch (caught) {
      if(active.current===turn)setError(caught instanceof Error ? caught.message : "Chưa tải được trang tiếp theo.");
    } finally { if(active.current===turn){active.current=null;setBusy("");} }
  }

  async function openPdf(sourceId:string) {
    if (active.current) return;
    const turn=active.current=new AbortController();
    setBusy("open");
    try {
      await guard(turn);
      router.push("/read/"+encodeURIComponent(sourceId));
    } catch { if(active.current===turn)setError("Chưa mở được tài liệu. Kiểm tra tài khoản rồi thử lại."); }
    finally { if(active.current===turn){active.current=null;setBusy("");} }
  }

  async function pickPdf(mode: "drive" | "upload" = "drive", resume = false) {
    if (active.current) return;
    const turn = active.current = new AbortController();
    setBusy("picker"); setError(""); setNotice("");
    try {
      const grant = await api<unknown>(
        resume ? "/api/google/picker-token?resume=1" : "/api/google/picker-token", { method: "POST", signal: turn.signal });
      await guard(turn);
      if (!resume) {
        if (!grant || typeof grant !== "object" || Object.keys(grant).length !== 1 ||
            !("url" in grant) || typeof grant.url !== "string" || !grant.url.trim())
          throw new Error("Chưa thể bắt đầu chọn PDF. Hãy tải lại trang.");
        try { sessionStorage.setItem("margin:picker", mode); } catch {}
        window.location.assign(grant.url); return;
      }
      if (!isPickerGrant(grant)) throw new Error("Chưa nhận đủ thông tin chọn PDF. Hãy tải lại trang và chọn lại.");
      observe("picker_open");
      const selection = mode==="upload" ? await selectDevice(turn) : "picker";
      if (!selection) return;
      await guard(turn);
      if(selection!=="picker")setBusy("upload");
      const ids = selection!=="picker" ? [await uploadDevicePdf(selection,grant.accessToken,turn.signal)] :
        await openPdfPicker(grant, mode, turn.signal).catch(() => {
        throw new Error("Chưa mở hoặc xác nhận được tệp. Nếu đã tải lên, hãy chọn lại từ Drive.");
      });
      await guard(turn);
      observe(ids.length ? "picked" : "picker_closed");
      if (!ids.length) { setNotice("Đã đóng trình chọn. Nếu tệp đã tải lên, hãy chọn lại từ Drive."); return; }
      await importPicked(ids, turn);
    } catch (caught) {
      if (!turn.signal.aborted) setError(caught instanceof Error ? caught.message : "Không mở được Google Picker.");
    } finally { if (active.current === turn) { active.current = null; setBusy(""); } }
  }

  async function importPicked(ids: string[], turn = new AbortController()) {
    if (active.current && active.current !== turn) return;
    active.current = turn;
    setBusy("import"); setError(""); setNotice("");
    try { await guard(turn); }
    catch { if(active.current===turn){stop(); setError("Chưa xác nhận được phiên Google.");} return; }
    const queue = importQueue(connection.current);
    const left = new Set([...queue.read(), ...pending, ...ids]);
    const saved = () => { setPending([...left]); return queue.save([...left]); };
    let durable = saved();
    const confirmed: string[] = [];
    try {
      for (const id of new Set(ids)) {
        if (turn.signal.aborted) return;
        try {
          await guard(turn);
          await reconcileImport(id);
          await guard(turn);
          linkImport(id); observe("import_ok"); confirmed.push(id); left.delete(id); durable = saved() && durable;
        } catch (e) {
          if(active.current!==turn)return;
          observe("import_error");
          const detail=e instanceof Error ? e.message : "Chưa xác nhận được tệp.";
          setError(previous=>[previous,"…"+id.slice(-7)+" · "+detail].filter(Boolean).join(" "));
          if (e instanceof ApiError && [401, 409].includes(e.status)) break;
        }
      }
      if (turn.signal.aborted) return;
      if (!durable) {
        setError(previous => [previous, "Trình duyệt không lưu được lượt nhập. Có thể chọn lại từ Drive."].filter(Boolean).join(" "));
      }
      if (confirmed.length) setNotice(`Đã đăng ký ${confirmed.length} PDF. Mở tài liệu để kiểm tra bản đọc.`);
      if (confirmed.length) {
        try {
          const library = await api<{ documents: LibraryItem[]; nextPageToken: string | null }>("/api/library");
          await guard(turn);
          resetList(library.documents,library.nextPageToken);
        } catch {
          if(active.current!==turn)return;
          setError(previous => [previous, "Chưa tải lại được thư viện. Hãy làm mới thư viện."].filter(Boolean).join(" "));
          return;
        }
        if (durable && !left.size && !turn.signal.aborted) router.push("/read/" + confirmed[0]);
      }
    } finally { if (active.current === turn) { active.current = null; setBusy(""); } }
  }

  if (auth === "loading") return <main className="center-screen"><div className="mark small">M</div><p>Đang mở Margin…</p></main>;
  if (auth === "setup") return <main className="center-screen setup-screen"><div className="mark">M</div><h1>Ứng dụng chưa sẵn sàng.</h1><p>Kết nối Google và dịch vụ học tập chưa được thiết lập đầy đủ.</p><p className="quiet">Vui lòng liên hệ người quản lý để hoàn tất kết nối.</p></main>;
  if (auth === "signed-out") return <main className="welcome"><div className="welcome-inner"><div className="wordmark"><span className="mark small">M</span>Margin</div><div className="welcome-copy"><span className="eyebrow">KHÔNG GIAN HỌC TẬP</span><h1>Hiểu sâu kiến thức.<br/>Vững vàng mỗi bài học.</h1><p>Đọc giáo trình, hiểu các cơ chế và luyện trắc nghiệm bằng tiếng Việt. PDF được lưu trong Google Drive riêng của bạn. Margin lưu tiến độ tạo đề và bài làm theo tài khoản trên máy chủ.</p><button className="button primary" onClick={() => void connect()} disabled={!!busy}>{busy === "connect" ? "Đang kết nối…" : "Tiếp tục với Google"}</button>{notice && <p className="inline-notice">{notice}</p>}{error && <p className="inline-error" role="alert">{vietnameseMessage(error)}</p>}</div><div className="welcome-foot">Một nơi tập trung cho việc học.</div></div></main>;

  const filtered = documents.filter((item) => item.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
  const pickerMissing = missingPicker(missing);
  return <div className="library-shell"><header className="library-header"><div className="wordmark"><span className="mark small">M</span>Margin</div><button className="account-button" onClick={() => void disconnect()} disabled={!!busy} title={`Drive riêng của ${email}`}><span className="account-email">{email}</span><span className="account-action">Ngắt kết nối</span></button></header><main className="library-main">
    {error && <div className="alert error" role="alert">{vietnameseMessage(error)}<button onClick={() => setError("")} aria-label="Đóng thông báo lỗi">×</button></div>}
    {notice && <div className="alert notice" role="status">{notice}<button onClick={() => setNotice("")} aria-label="Đóng thông báo">×</button></div>}
    <div className="library-heading"><div><span className="eyebrow">THƯ VIỆN</span><h1>Tài liệu của bạn</h1><p>Mở tài liệu và tiếp tục từ nơi bạn đã đọc.</p></div><div className="import-actions">
      <button className="button primary" onClick={() => void pickPdf("upload")} disabled={!!busy || pickerMissing}>Tải PDF từ thiết bị</button>
      <button className="button secondary" onClick={() => void pickPdf()} disabled={!!busy || pickerMissing}>Chọn từ Drive</button>
    </div></div>
    {choose && <div className="quiet-banner">
      <p>Chọn một tệp PDF để lưu vào Google Drive của bạn và mở trong Margin.</p>
      <input type="file" aria-label="Chọn PDF từ thiết bị" accept="application/pdf,.pdf"
        onChange={event=>{ const file=event.target.files?.[0]; if(file)choose(file); }} />
      <button className="text-link" onClick={()=>choose("picker")}>Dùng trình chọn Google</button>
    </div>}
    {busy === "upload" && <p role="status">Đang tải PDF lên Drive…</p>}
    {busy === "import" && <p role="status">Đang kiểm tra từng tệp trên Drive…</p>}
    {(busy==="import" || busy==="upload" || busy==="picker" || busy==="more") && <button className="text-link" onClick={stop}>Dừng chờ</button>}
    {!!pending.length && <div className="quiet-banner">Còn {pending.length} tệp chưa xác nhận.
      {pending.map(fileId=><button key={fileId} className="text-link" disabled={!!busy} onClick={()=>void importPicked([fileId])}>Thử lại …{fileId.slice(-7)}</button>)}
      <button className="button secondary" disabled={!!busy} onClick={() => void importPicked(pending)}>Hoàn tất nhập</button>
      <button className="button secondary" disabled={!!busy} onClick={() => { if(importQueue(connection.current).save([]))setPending([]);else setError("Chưa xóa được lượt nhập trên trình duyệt."); }}>Bỏ lượt nhập</button></div>}
    {journal && <button className="text-link" onClick={() => void downloadRuntime().catch(() => setError("Chưa tải được nhật ký."))}>Tải nhật ký thư viện</button>}
    {journal && <details><summary>Nhật ký từng lần mở hoặc nhập</summary>
      <button className="text-link" onClick={()=>void journeyChoices().then(setJourneys,()=>setError("Chưa tải được danh sách nhật ký."))}>Xem danh sách</button>
      {journeys.map(correlation=><button key={correlation} className="text-link"
        onClick={()=>void downloadRuntime(new URLSearchParams({correlation})).catch(()=>setError("Chưa tải được nhật ký."))}>
        Tải nhật ký · {correlation.slice(0,8)}</button>)}
    </details>}
    {pickerMissing && <div className="quiet-banner">Trình chọn Google Drive chưa sẵn sàng. Vui lòng liên hệ người quản lý để hoàn tất kết nối.</div>}
    {!missing.includes("NVIDIA_API_KEY") ? null : <div className="quiet-banner">Bạn có thể đọc PDF. Dịch vụ tóm tắt và trắc nghiệm đang chờ thiết lập.</div>}
    <label className="search"><span>Tìm trong thư viện</span><input value={search} onChange={(event) => { if(busy==="more")stop(); setSearch(event.target.value); }} placeholder="Tìm tài liệu PDF" /></label>
    {(nextPageToken || incomplete) && <p role="status">Danh sách chưa đầy đủ. {busy==="more" ? "Đang tìm các trang tiếp theo…" : ""}</p>}
    {documents.length || nextPageToken || incomplete ? <>{filtered.length ? <div className="document-list">{filtered.map((item) => <button key={item.sourceId} className="document-row" disabled={!!busy} onClick={() => void openPdf(item.sourceId)}><span className="pdf-symbol">PDF</span><span className="document-row-text"><strong>{item.name}</strong><small>Drive · …{item.sourceId.slice(-7)}</small></span><span className="arrow">↗</span></button>)}</div> : <div className="empty-list">{nextPageToken || incomplete ? "Chưa thấy tài liệu phù hợp ở các trang đã tải." : "Không tìm thấy tài liệu phù hợp."}</div>}{nextPageToken && <button className="button secondary load-more" onClick={() => void loadMore()} disabled={!!busy}>{busy === "more" ? "Đang tải…" : search ? "Tìm ở các trang còn lại" : "Xem thêm"}</button>}</> : <div className="empty-library"><div className="empty-icon">▤</div><h2>Bắt đầu với một tài liệu.</h2><p>Chọn PDF có sẵn trong Drive hoặc tải tài liệu lên.</p><button className="button secondary" onClick={() => void pickPdf()} disabled={!!busy || pickerMissing}>Chọn tài liệu PDF</button></div>}
  </main></div>;
}
