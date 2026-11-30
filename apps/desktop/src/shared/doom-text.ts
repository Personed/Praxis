/** DOOM home and game iframe copy in en / pt / zh. */
import { type GroupRoomLocale, resolveGroupRoomLocale } from "./group-room-locale";
import { lookupCatalogText } from "./i18n-catalog";

export const DOOM_TEXT_EN = {
  "doom.openNavigation": "Open navigation",
  "doom.gameVolume": "Game volume",
  "doom.controls": "DOOM controls",
  "doom.move": "Move",
  "doom.aim": "Aim",
  "doom.shoot": "Shoot",
  "doom.interact": "Interact",
  "doom.run": "Run",
  "doom.releaseMouse": "Release mouse",
  "doom.clickKey": "Click",
  "doom.spaceKey": "Space",
  "doom.clickToPlay": "Click to play",
  "doom.clickToContinue": "Click to continue · Esc to release",
  "doom.loading": "Loading DOOM…",
  "doom.startError": "Couldn't start DOOM.",
  "doom.mouseCaptureError": "Couldn't capture the mouse. Click DOOM to try again.",
  "doom.ariaLabel": "DOOM. Click to play. Mouse to aim, click to shoot, Esc to release.",
} as const;

export type DoomTextKey = keyof typeof DOOM_TEXT_EN;

export const DOOM_TEXT_PT: Record<DoomTextKey, string> = {
  "doom.openNavigation": "Abrir navegação",
  "doom.gameVolume": "Volume do jogo",
  "doom.controls": "Controles do DOOM",
  "doom.move": "Mover",
  "doom.aim": "Mirar",
  "doom.shoot": "Atirar",
  "doom.interact": "Interagir",
  "doom.run": "Correr",
  "doom.releaseMouse": "Liberar mouse",
  "doom.clickKey": "Clique",
  "doom.spaceKey": "Espaço",
  "doom.clickToPlay": "Clique para jogar",
  "doom.clickToContinue": "Clique para continuar · Esc para liberar",
  "doom.loading": "Carregando DOOM…",
  "doom.startError": "Não foi possível iniciar o DOOM.",
  "doom.mouseCaptureError":
    "Não foi possível capturar o mouse. Clique no DOOM para tentar novamente.",
  "doom.ariaLabel":
    "DOOM. Clique para jogar. Mouse para mirar, clique para atirar, Esc para liberar.",
};

export const DOOM_TEXT_ZH: Record<DoomTextKey, string> = {
  "doom.openNavigation": "打开导航",
  "doom.gameVolume": "游戏音量",
  "doom.controls": "DOOM 控制",
  "doom.move": "移动",
  "doom.aim": "瞄准",
  "doom.shoot": "射击",
  "doom.interact": "互动",
  "doom.run": "奔跑",
  "doom.releaseMouse": "释放鼠标",
  "doom.clickKey": "点击",
  "doom.spaceKey": "空格",
  "doom.clickToPlay": "点击开始游戏",
  "doom.clickToContinue": "点击继续 · Esc 释放鼠标",
  "doom.loading": "正在加载 DOOM…",
  "doom.startError": "无法启动 DOOM。",
  "doom.mouseCaptureError": "无法捕获鼠标。点击 DOOM 重试。",
  "doom.ariaLabel": "DOOM。点击开始游戏。鼠标瞄准，点击射击，Esc 释放鼠标。",
};

const DOOM_TEXT: Record<GroupRoomLocale, Partial<Record<DoomTextKey, string>>> = {
  en: DOOM_TEXT_EN,
  pt: DOOM_TEXT_PT,
  zh: DOOM_TEXT_ZH,
};

export function doomText(key: DoomTextKey, locale?: string | null): string {
  return lookupCatalogText(DOOM_TEXT_EN, DOOM_TEXT[resolveGroupRoomLocale(locale)], key);
}
