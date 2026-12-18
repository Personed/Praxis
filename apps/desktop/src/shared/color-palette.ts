/** Canonical Paper/Graphite/Coral scales for the Modus app palette. */
export const COLOR_PALETTE = {
  paper: {
    50: "#f3f1ec",
    100: "#edebe6",
    200: "#d9d7d2",
    300: "#bfbdb9",
    400: "#a3a19d",
    500: "#888681",
    600: "#6d6c67",
    700: "#54524e",
    800: "#3c3a36",
    900: "#252420",
  },
  graphite: {
    50: "#f8f7f4",
    100: "#ecebe8",
    200: "#d9d7d4",
    300: "#bfbdbb",
    400: "#a3a19f",
    500: "#878683",
    600: "#6d6c69",
    700: "#535250",
    800: "#3b3a38",
    900: "#1f1e1c",
  },
  coral: {
    50: "#fff4f1",
    100: "#ffe4de",
    200: "#fec9bd",
    300: "#ffa28c",
    400: "#ec7e65",
    500: "#e2664b",
    600: "#b1432c",
    700: "#802e1a",
    800: "#6a1a08",
    900: "#470a01",
  },
} as const;

export type ColorPaletteFamily = keyof typeof COLOR_PALETTE;
export type ColorPaletteStep = keyof (typeof COLOR_PALETTE)["paper"];

/** Horizonte window and webview colors. Keep the shared illustration scales independent. */
export const HORIZONTE = {
  dark: {
    canvas: "#0e1014",
    panel: "#12151a",
    surface: "#181c22",
    fg: "#f4f4f5",
    accent: "#ff7041",
    link: "#ff8259",
  },
  light: {
    canvas: "#fbfbfc",
    panel: "#f1f2f5",
    surface: "#ffffff",
    fg: "#1b1d23",
    accent: "#f86737",
    link: "#b13b13",
  },
} as const;
