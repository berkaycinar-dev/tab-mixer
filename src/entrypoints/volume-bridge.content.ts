import { browser } from 'wxt/browser';
import { GAIN_EVENT, MEDIA_CMD_EVENT, MEDIA_STATE_EVENT, READY_EVENT, isFrameMedia, type FrameMedia, type MediaCommand } from '@/lib/engine';
import type { ContentMessage, Message, Response } from '@/lib/messages';

// İzole bağlamda çalışır: arka plan ile sayfa motoru arasında köprü.
export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_start',
  allFrames: true,
  matchAboutBlank: true,
  main() {
    let gain = 1;
    const push = () => window.dispatchEvent(new CustomEvent(GAIN_EVENT, { detail: gain }));

    const command = (cmd: MediaCommand) => window.dispatchEvent(new CustomEvent(MEDIA_CMD_EVENT, { detail: cmd }));
    const report = (state: FrameMedia | null, reset = false) => {
      const msg: Message = { type: 'tm:media-state', state, reset };
      browser.runtime.sendMessage(msg).catch(() => {});
    };

    window.addEventListener(READY_EVENT, () => {
      push();
      command('report');
    });
    window.addEventListener(MEDIA_STATE_EVENT, (e) => {
      const detail = (e as CustomEvent).detail;
      if (typeof detail !== 'string') return;
      try {
        const state: unknown = JSON.parse(detail);
        if (isFrameMedia(state)) report(state);
      } catch {
        // Sayfanın sahte olayı olabilir; yok say.
      }
    });
    // Üst frame'de yeni belge: önceki belgenin frame kayıtları geçersiz.
    if (window === window.top) report(null, true);
    // Frame kapanıyor/önbelleğe giriyor: kaydını sil. Önbellekten dönünce yeniden bildir.
    window.addEventListener('pagehide', () => report(null));
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) command('report');
    });
    command('report'); // motor köprüden önce yüklendiyse

    browser.runtime.onMessage.addListener((msg: ContentMessage) => {
      if (msg?.type === 'tm:apply-gain') {
        gain = msg.gain;
        push();
      } else if (msg?.type === 'tm:media') {
        command(msg.cmd);
      }
    });
    browser.runtime
      .sendMessage({ type: 'tm:get-gain' })
      .then((res: Response<number>) => {
        if (res?.ok) {
          gain = res.data;
          push();
        }
      })
      .catch(() => {});
  },
});
