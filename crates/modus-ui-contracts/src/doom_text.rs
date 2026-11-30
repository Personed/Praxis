use crate::resolve_group_room_locale;

const DOOM_TEXT_EN: &[(&str, &str)] = &[
    ("doom.openNavigation", "Open navigation"),
    ("doom.gameVolume", "Game volume"),
    ("doom.controls", "DOOM controls"),
    ("doom.move", "Move"),
    ("doom.aim", "Aim"),
    ("doom.shoot", "Shoot"),
    ("doom.interact", "Interact"),
    ("doom.run", "Run"),
    ("doom.releaseMouse", "Release mouse"),
    ("doom.clickKey", "Click"),
    ("doom.spaceKey", "Space"),
    ("doom.clickToPlay", "Click to play"),
    ("doom.clickToContinue", "Click to continue · Esc to release"),
    ("doom.loading", "Loading DOOM…"),
    ("doom.startError", "Couldn't start DOOM."),
    (
        "doom.mouseCaptureError",
        "Couldn't capture the mouse. Click DOOM to try again.",
    ),
    (
        "doom.ariaLabel",
        "DOOM. Click to play. Mouse to aim, click to shoot, Esc to release.",
    ),
];

const DOOM_TEXT_PT: &[(&str, &str)] = &[
    ("doom.openNavigation", "Abrir navegação"),
    ("doom.gameVolume", "Volume do jogo"),
    ("doom.controls", "Controles do DOOM"),
    ("doom.move", "Mover"),
    ("doom.aim", "Mirar"),
    ("doom.shoot", "Atirar"),
    ("doom.interact", "Interagir"),
    ("doom.run", "Correr"),
    ("doom.releaseMouse", "Liberar mouse"),
    ("doom.clickKey", "Clique"),
    ("doom.spaceKey", "Espaço"),
    ("doom.clickToPlay", "Clique para jogar"),
    (
        "doom.clickToContinue",
        "Clique para continuar · Esc para liberar",
    ),
    ("doom.loading", "Carregando DOOM…"),
    ("doom.startError", "Não foi possível iniciar o DOOM."),
    (
        "doom.mouseCaptureError",
        "Não foi possível capturar o mouse. Clique no DOOM para tentar novamente.",
    ),
    (
        "doom.ariaLabel",
        "DOOM. Clique para jogar. Mouse para mirar, clique para atirar, Esc para liberar.",
    ),
];

const DOOM_TEXT_ZH: &[(&str, &str)] = &[
    ("doom.openNavigation", "打开导航"),
    ("doom.gameVolume", "游戏音量"),
    ("doom.controls", "DOOM 控制"),
    ("doom.move", "移动"),
    ("doom.aim", "瞄准"),
    ("doom.shoot", "射击"),
    ("doom.interact", "互动"),
    ("doom.run", "奔跑"),
    ("doom.releaseMouse", "释放鼠标"),
    ("doom.clickKey", "点击"),
    ("doom.spaceKey", "空格"),
    ("doom.clickToPlay", "点击开始游戏"),
    ("doom.clickToContinue", "点击继续 · Esc 释放鼠标"),
    ("doom.loading", "正在加载 DOOM…"),
    ("doom.startError", "无法启动 DOOM。"),
    ("doom.mouseCaptureError", "无法捕获鼠标。点击 DOOM 重试。"),
    (
        "doom.ariaLabel",
        "DOOM。点击开始游戏。鼠标瞄准，点击射击，Esc 释放鼠标。",
    ),
];

fn lookup<'a>(table: &'a [(&'a str, &'a str)], key: &str) -> Option<&'a str> {
    table
        .iter()
        .find_map(|(entry, value)| (*entry == key).then_some(*value))
        .filter(|value| !value.is_empty())
}

/// DOOM home and game iframe copy with pt/zh localized fallback.
pub fn doom_text(key: &str, locale: Option<&str>) -> String {
    let localized = match resolve_group_room_locale(locale) {
        "pt" => DOOM_TEXT_PT,
        "zh" => DOOM_TEXT_ZH,
        _ => DOOM_TEXT_EN,
    };
    lookup(localized, key)
        .or_else(|| lookup(DOOM_TEXT_EN, key))
        .unwrap_or(key)
        .to_string()
}
