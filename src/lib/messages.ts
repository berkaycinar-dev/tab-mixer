import { browser } from 'wxt/browser';
import type { FrameMedia, MediaCommand } from './engine';

/** Sekmedeki medyanın durumu (null: medya yok ya da sayfaya erişilemiyor). */
export type MediaState = 'playing' | 'paused' | null;

export interface TabInfo {
  id: number;
  windowId: number;
  title: string;
  url: string;
  favIconUrl?: string;
  audible: boolean;
  muted: boolean;
  active: boolean;
  /** 1 = %100 */
  gain: number;
  /** Bu sitenin ses seviyesi kalıcı olarak hatırlanıyor mu (null: hatırlanamaz sayfa) */
  remembered: boolean | null;
  media: MediaState;
}

/** Popup / content → background */
export type Message =
  | { type: 'tm:list' }
  | { type: 'tm:set-muted'; tabId: number; muted: boolean }
  | { type: 'tm:set-gain'; tabId: number; gain: number }
  | { type: 'tm:get-gain' }
  | { type: 'tm:remember'; tabId: number; on: boolean }
  | { type: 'tm:focus'; tabId: number }
  | { type: 'tm:close'; tabId: number }
  | { type: 'tm:set-playing'; tabId: number; playing: boolean }
  /** Köprü → background: gönderen frame'in medya durumu (null: medya yok / sayfa kapanıyor; reset: üst frame yeni belge açtı) */
  | { type: 'tm:media-state'; state: FrameMedia | null; reset?: boolean };

/** Background → content */
export type ContentMessage = { type: 'tm:apply-gain'; gain: number } | { type: 'tm:media'; cmd: MediaCommand };

export type Response<T> = { ok: true; data: T } | { ok: false; error: string };

export async function send<T>(msg: Message): Promise<T> {
  const res = (await browser.runtime.sendMessage(msg)) as Response<T>;
  if (!res?.ok) throw new Error(res?.error ?? 'Yanıt yok');
  return res.data;
}
