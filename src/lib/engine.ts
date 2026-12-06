/**
 * Sayfa bağlamında (MAIN world) çalışan ses motoru.
 * Tarayıcı API'si kullanmaz; köprü content script'ten CustomEvent ile kazanç alır.
 *
 * - Web Audio: destination'a giden her bağlantı, bağlam başına bir master GainNode'dan geçer.
 * - <audio>/<video>: `volume` sarmalanır; site kendi değerini görür, gerçek ses = site × min(kazanç, 1).
 * - Kazanç > 1: CORS/DRM açısından güvenli elementler Web Audio üzerinden güçlendirilir.
 * - Oynat/duraklat: sessize alınmamış medya elementlerinin durumu köprüye bildirilir; komutla duraklatılır/devam ettirilir.
 */
export const GAIN_EVENT = 'tab-mixer:gain';
export const READY_EVENT = 'tab-mixer:ready';
/** Motor → köprü: frame'in medya durumu (JSON metni; dünyalar arası nesne aktarımına güvenme). */
export const MEDIA_STATE_EVENT = 'tab-mixer:media-state';
/** Köprü → motor: medya komutu. */
export const MEDIA_CMD_EVENT = 'tab-mixer:media-cmd';
export const MAX_GAIN = 6;

/** Bir frame'in medya durumu. */
export interface FrameMedia {
  /** Kaynağı olan (sessize alınmamış) medya elementi var mı */
  has: boolean;
  /** En az biri çalıyor mu */
  playing: boolean;
  /** Bu eklentinin duraklattığı, devam ettirilebilecek element var mı */
  ours: boolean;
  /** Bu frame'de son oynatma zamanı (ms) */
  at: number;
}

/**
 * pause: çalanların hepsini duraklat.
 * resume: yalnızca bizim duraklattıklarımızı devam ettir.
 * resume-last: bizim duraklattığımız yoksa en son çalanı devam ettir.
 * report: durumu yeniden bildir.
 */
export type MediaCommand = 'pause' | 'resume' | 'resume-last' | 'report';
export const MEDIA_COMMANDS: readonly string[] = ['pause', 'resume', 'resume-last', 'report'] satisfies MediaCommand[];

export function isFrameMedia(v: unknown): v is FrameMedia {
  const m = v as FrameMedia;
  return (
    !!m &&
    typeof m === 'object' &&
    typeof m.has === 'boolean' &&
    typeof m.playing === 'boolean' &&
    typeof m.ours === 'boolean' &&
    typeof m.at === 'number' &&
    Number.isFinite(m.at)
  );
}

const INSTALLED = Symbol.for('tab-mixer.engine');

export function installEngine() {
  const g = globalThis as any;
  if (g[INSTALLED]) return;
  g[INSTALLED] = true;

  let gain = 1;
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

  function ramp(param: AudioParam, ctx: BaseAudioContext, value: number) {
    try {
      param.cancelScheduledValues(ctx.currentTime);
      param.setTargetAtTime(value, ctx.currentTime, 0.015);
    } catch {
      param.value = value;
    }
  }

  // ---------------------------------------------------------------- Web Audio
  const hasWebAudio = typeof AudioNode !== 'undefined' && typeof AudioContext !== 'undefined';
  const AN = hasWebAudio ? AudioNode.prototype : null;
  const origConnect = AN?.connect as ((...a: any[]) => any) | undefined;
  const origDisconnect = AN?.disconnect as ((...a: any[]) => any) | undefined;
  const masterMap = new WeakMap<BaseAudioContext, GainNode>();
  const masters = new Set<WeakRef<GainNode>>();
  /** Sayfanın kendi Web Audio grafiğine bağladığı elementler (master zaten ölçekliyor). */
  const pageRouted = new WeakSet<HTMLMediaElement>();
  const rawCreateMES = hasWebAudio ? AudioContext.prototype.createMediaElementSource : null;

  function masterFor(dest: AudioDestinationNode): AudioNode {
    const ctx = dest.context;
    if (typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext) return dest;
    let m = masterMap.get(ctx);
    if (!m) {
      m = ctx.createGain();
      m.gain.value = gain;
      origConnect!.call(m, dest);
      masterMap.set(ctx, m);
      masters.add(new WeakRef(m));
    }
    return m;
  }

  if (AN && origConnect && origDisconnect) {
    AN.connect = function (this: AudioNode, dest: any, ...rest: any[]) {
      if (dest instanceof AudioDestinationNode && this !== masterMap.get(dest.context)) {
        origConnect.call(this, masterFor(dest), ...rest);
        return dest; // zincirleme semantiğini koru
      }
      return origConnect.call(this, dest, ...rest);
    } as typeof AN.connect;

    AN.disconnect = function (this: AudioNode, ...args: any[]) {
      if (args[0] instanceof AudioDestinationNode) {
        const m = masterMap.get(args[0].context);
        if (m && this !== m) args[0] = m;
      }
      return origDisconnect.apply(this, args);
    } as typeof AN.disconnect;

    AudioContext.prototype.createMediaElementSource = function (el: HTMLMediaElement) {
      const node = rawCreateMES!.call(this, el);
      pageRouted.add(el);
      apply(el);
      return node;
    };
  }

  // ------------------------------------------------------------ Media element
  const MP = HTMLMediaElement.prototype;
  const volDesc = Object.getOwnPropertyDescriptor(MP, 'volume')!;
  const origGetVol = volDesc.get!;
  const origSetVol = volDesc.set!;
  const siteVol = new WeakMap<HTMLMediaElement, number>();
  const trackedSet = new WeakSet<HTMLMediaElement>();
  const tracked = new Set<WeakRef<HTMLMediaElement>>();
  /** Bizim güçlendirme için Web Audio'ya aldığımız elementler. */
  const ourRouted = new WeakMap<HTMLMediaElement, GainNode>();
  let ownCtx: AudioContext | null = null;

  function track(el: HTMLMediaElement) {
    if (trackedSet.has(el)) return;
    trackedSet.add(el);
    tracked.add(new WeakRef(el));
    if (!siteVol.has(el)) siteVol.set(el, origGetVol.call(el));
    watchMedia(el);
  }

  function setReal(el: HTMLMediaElement, v: number) {
    v = clamp01(v);
    if (Math.abs(origGetVol.call(el) - v) > 1e-4) origSetVol.call(el, v);
  }

  function canRoute(el: HTMLMediaElement): boolean {
    if (!hasWebAudio || (el as any).mediaKeys) return false; // DRM içerik Web Audio'da sessizleşir
    const src = el.currentSrc || el.src;
    if (!src) return false;
    if (src.startsWith('blob:') || src.startsWith('data:')) return true;
    try {
      if (new URL(src, location.href).origin === location.origin) return true;
    } catch {
      return false;
    }
    return el.crossOrigin != null; // CORS istenmiş; aksi halde çıkış sessiz olurdu
  }

  function route(el: HTMLMediaElement): boolean {
    try {
      ownCtx ??= new AudioContext();
      if (ownCtx.state !== 'running') {
        // Otomatik oynatma politikası: çalışmıyorsa yönlendirme (sessizlik riski), açılınca tekrar dene.
        ownCtx.resume().then(applyAll, () => {});
        return false;
      }
      const src = rawCreateMES!.call(ownCtx, el);
      const node = ownCtx.createGain();
      node.gain.value = gain;
      origConnect!.call(src, node);
      origConnect!.call(node, ownCtx.destination);
      ourRouted.set(el, node);
      return true;
    } catch {
      return false;
    }
  }

  function apply(el: HTMLMediaElement) {
    track(el);
    const sv = siteVol.get(el)!;
    const node = ourRouted.get(el);
    if (node) {
      ramp(node.gain, node.context, gain);
      setReal(el, sv);
    } else if (pageRouted.has(el)) {
      setReal(el, sv);
    } else if (gain > 1 && canRoute(el) && route(el)) {
      setReal(el, sv);
    } else {
      setReal(el, sv * Math.min(gain, 1));
    }
  }

  function applyAll() {
    for (const m of masters) {
      const node = m.deref();
      if (node) ramp(node.gain, node.context, gain);
      else masters.delete(m);
    }
    for (const r of tracked) {
      const el = r.deref();
      if (el) apply(el);
      else tracked.delete(r);
    }
    document.querySelectorAll('audio, video').forEach((el) => apply(el as HTMLMediaElement));
  }

  Object.defineProperty(MP, 'volume', {
    configurable: true,
    enumerable: volDesc.enumerable,
    get(this: HTMLMediaElement) {
      return siteVol.has(this) ? siteVol.get(this)! : origGetVol.call(this);
    },
    set(this: HTMLMediaElement, value: number) {
      const v = Number(value);
      if (!Number.isFinite(v)) throw new TypeError("Failed to set the 'volume' property: The provided double value is non-finite.");
      if (v < 0 || v > 1) throw new DOMException(`The volume provided (${v}) is outside the range [0, 1].`, 'IndexSizeError');
      track(this);
      siteVol.set(this, v);
      apply(this);
    },
  });

  const origPlay = MP.play;
  MP.play = function (this: HTMLMediaElement, ...args: []) {
    try {
      apply(this);
    } catch {}
    return origPlay.apply(this, args);
  };

  for (const type of ['loadstart', 'play']) {
    document.addEventListener(
      type,
      (e) => {
        if (e.target instanceof HTMLMediaElement) apply(e.target);
      },
      true,
    );
  }

  // ------------------------------------------------------------- Oynat / duraklat
  /** Bizim duraklattıklarımız: "devam" yalnızca bunları oynatır. */
  const pausedByUs = new Set<HTMLMediaElement>();
  /** Bizim play() çağrımızdan gelen 'play' olayını kullanıcınınkinden ayırmak için. */
  const resumingByUs = new WeakSet<HTMLMediaElement>();
  let lastPlayed: WeakRef<HTMLMediaElement> | null = null;
  let lastPlayAt = 0;
  const EMPTY: FrameMedia = { has: false, playing: false, ours: false, at: 0 };
  const EMPTY_JSON = JSON.stringify(EMPTY);
  let lastReport = EMPTY_JSON;
  let reportTimer: ReturnType<typeof setTimeout> | undefined;

  const hasSource = (el: HTMLMediaElement) => !!(el.currentSrc || el.src || el.srcObject);
  const isPlaying = (el: HTMLMediaElement) => !el.paused && !el.ended;
  /** Sessize alınmış (ör. arka plan videosu) elementler sayılmaz; bizim duraklattıklarımız hariç. */
  const isCandidate = (el: HTMLMediaElement) => hasSource(el) && (!el.muted || pausedByUs.has(el));

  function allMedia(): Set<HTMLMediaElement> {
    const out = new Set<HTMLMediaElement>();
    for (const r of tracked) {
      const el = r.deref();
      if (el) out.add(el);
      else tracked.delete(r);
    }
    document.querySelectorAll('audio, video').forEach((el) => out.add(el as HTMLMediaElement));
    return out;
  }

  function report() {
    reportTimer = undefined;
    for (const el of pausedByUs) if (!hasSource(el)) pausedByUs.delete(el);
    let has = false;
    let playing = false;
    for (const el of allMedia()) {
      if (!isCandidate(el)) continue;
      has = true;
      if (isPlaying(el)) playing = true;
    }
    const json = has ? JSON.stringify({ has, playing, ours: pausedByUs.size > 0, at: lastPlayAt } satisfies FrameMedia) : EMPTY_JSON;
    if (json === lastReport) return;
    lastReport = json;
    window.dispatchEvent(new CustomEvent(MEDIA_STATE_EVENT, { detail: json }));
  }

  /** Olay patlamalarını tek bildirimde topla. */
  function scheduleReport() {
    reportTimer ??= setTimeout(report, 50);
  }

  function onMediaEvent(e: Event) {
    const el = e.currentTarget as HTMLMediaElement;
    if (e.type === 'play') {
      if (resumingByUs.has(el)) resumingByUs.delete(el);
      else pausedByUs.clear(); // kullanıcı/sayfa kendisi oynattı: kontrolü ona bırak
      if (!el.muted) {
        lastPlayed = new WeakRef(el);
        lastPlayAt = Date.now();
      }
    } else if (e.type === 'emptied') {
      pausedByUs.delete(el);
    }
    scheduleReport();
  }

  const WATCHED = ['play', 'pause', 'ended', 'emptied', 'loadedmetadata', 'volumechange'];
  /** Elementin kendisini dinle: DOM dışındaki (new Audio()) elementler de kapsansın. */
  function watchMedia(el: HTMLMediaElement) {
    for (const type of WATCHED) el.addEventListener(type, onMediaEvent);
    scheduleReport();
  }

  function playSafe(el: HTMLMediaElement) {
    resumingByUs.add(el);
    const fail = () => {
      resumingByUs.delete(el);
      scheduleReport();
    };
    try {
      el.play()?.catch?.(fail); // otomatik oynatma politikası reddedebilir
    } catch {
      fail();
    }
  }

  function runMediaCommand(cmd: MediaCommand) {
    switch (cmd) {
      case 'pause':
        for (const el of allMedia()) {
          track(el);
          if (isCandidate(el) && isPlaying(el)) {
            pausedByUs.add(el);
            el.pause();
          }
        }
        break;
      case 'resume':
      case 'resume-last': {
        const targets = [...pausedByUs].filter((el) => el.paused && hasSource(el));
        if (targets.length === 0 && cmd === 'resume-last') {
          const el = lastPlayed?.deref();
          if (el && el.paused && hasSource(el)) targets.push(el);
        }
        pausedByUs.clear();
        targets.forEach(playSafe);
        break;
      }
      case 'report':
        // Motor sonradan yüklendiyse (kurulumda açık sekmeler) mevcut elementleri yakala.
        document.querySelectorAll('audio, video').forEach((el) => track(el as HTMLMediaElement));
        lastReport = EMPTY_JSON; // medya varsa yeniden gönder
        break;
    }
    scheduleReport();
  }

  // Medya olayları kabarcıklanmaz; yakalama aşamasında takibe al.
  // (Hedefe ulaşmadan elemente eklenen dinleyici aynı olayda da çalışır.)
  for (const type of WATCHED) {
    document.addEventListener(
      type,
      (e) => {
        if (e.target instanceof HTMLMediaElement) track(e.target);
      },
      true,
    );
  }

  // ------------------------------------------------------------- Köprü bağlantısı
  window.addEventListener(MEDIA_CMD_EVENT, (e) => {
    const cmd = (e as CustomEvent).detail;
    if (typeof cmd === 'string' && MEDIA_COMMANDS.includes(cmd)) runMediaCommand(cmd as MediaCommand);
  });
  window.addEventListener(GAIN_EVENT, (e) => {
    const v = (e as CustomEvent).detail;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX_GAIN || v === gain) return;
    gain = v;
    applyAll();
  });
  window.dispatchEvent(new CustomEvent(READY_EVENT));
}
