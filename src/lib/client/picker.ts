type PickerWindow = Window & { gapi?: { load: (name: string, callback: () => void) => void }; google?: { picker: any } };

let loading: Promise<void> | null = null;

function loadPicker(): Promise<void> {
  if (loading) return loading;
  loading = new Promise<void>((resolve, reject) => {
    const current = window as PickerWindow;
    const ready = () => {
      if (!current.gapi) { reject(new Error("Google Picker did not load.")); return; }
      current.gapi.load("picker", resolve);
    };
    if (current.google?.picker && current.gapi) { resolve(); return; }
    if (current.gapi) { ready(); return; }
    const script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js"; script.async = true;
    script.onload = ready;
    script.onerror = () => reject(new Error("Google Picker script could not load."));
    document.head.appendChild(script);
  }).catch((error) => { loading = null; throw error; });
  return loading;
}

export type PickerGrant = { accessToken: string; picker: { apiKey: string; appId: string } };

export function isPickerGrant(value: unknown): value is PickerGrant {
  if (!value || typeof value !== "object" || "url" in value || Object.keys(value).length !== 2) return false;
  const { accessToken, picker } = value as Partial<PickerGrant>;
  return typeof accessToken === "string" && !!accessToken.trim() &&
    !!picker && typeof picker === "object" && Object.keys(picker).length === 2 &&
    typeof picker.apiKey === "string" && !!picker.apiKey && !/[\s\p{Cc}]/u.test(picker.apiKey) &&
    typeof picker.appId === "string" && /^[0-9]+$/.test(picker.appId) && /[1-9]/.test(picker.appId);
}

export async function openPdfPicker(grant: PickerGrant, mode: "upload" | "drive", signal: AbortSignal): Promise<string[]> {
  const { accessToken, picker: { apiKey, appId } } = grant;
  if (signal.aborted) return [];
  let cancelled: () => void = () => {};
  const stopLoading = new Promise<void>(resolve => { cancelled = resolve; });
  signal.addEventListener("abort", cancelled, { once: true });
  try {
    await Promise.race([loadPicker(), stopLoading]);
  } finally { signal.removeEventListener("abort", cancelled); }
  if (signal.aborted) return [];
  const picker = (window as PickerWindow).google?.picker;
  if (!picker) throw new Error("Google Picker is unavailable.");
  const view = mode === "upload" ? new picker.DocsUploadView() :
    new picker.DocsView().setMimeTypes("application/pdf").setIncludeFolders(false);
  return new Promise((resolve, reject) => {
    let closed = false;
    const stop = () => finish([]);
    function finish(ids: string[] | null) {
      if (closed) return;
      closed = true;
      signal.removeEventListener("abort", stop);
      dialog.dispose?.();
      if (ids) resolve(ids);
      else reject(new Error("Chưa xác nhận được tệp. Nếu đã tải lên, hãy chọn lại từ Drive."));
    }
    const dialog = new picker.PickerBuilder().setLocale("vi").addView(view)
      .setOAuthToken(accessToken).setDeveloperKey(apiKey).setAppId(appId)
      .setOrigin(window.location.origin)
      .setCallback((event: Record<string, unknown>) => {
        const action = event[picker.Response.ACTION];
        if (action === picker.Action.CANCEL) return stop();
        if (action !== picker.Action.PICKED) return;
        const docs = event[picker.Response.DOCUMENTS];
        const ids = Array.isArray(docs) ? docs.map(d => d?.[picker.Document.ID])
          .filter((v): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{8,160}$/.test(v)) : [];
        finish(ids.length ? [...new Set(ids)] : null);
      }).build();
    signal.addEventListener("abort", stop, { once: true });
    dialog.setVisible(true);
  });
}
