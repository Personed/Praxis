/** Canonical Paper/Graphite/Coral scales for the Modus app palette. */
export const COLOR_PALETTE = {
  paper: {
    50: "#F3F1EC",
    100: "#EDEBE6",
    200: "#D9D7D2",
    300: "#BFBDB9",
    400: "#A3A19D",
    500: "#888681",
    600: "#6D6C67",
    700: "#54524E",
    800: "#3C3A36",
    900: "#252420",
  },
  graphite: {
    50: "#F8F7F4",
    100: "#ECEBE8",
    200: "#D9D7D4",
    300: "#BFBDBB",
    400: "#A3A19F",
    500: "#878683",
    600: "#6D6C69",
    700: "#535250",
    800: "#3B3A38",
    900: "#1F1E1C",
  },
  coral: {
    50: "#FFF4F1",
    100: "#FFE4DE",
    200: "#FEC9BD",
    300: "#FFA28C",
    400: "#EC7E65",
    500: "#E2664B",
    600: "#B1432C",
    700: "#802E1A",
    800: "#6A1A08",
    900: "#470A01",
  },
} as const;

export type ColorPaletteFamily = keyof typeof COLOR_PALETTE;
export type ColorPaletteStep = keyof (typeof COLOR_PALETTE)["paper"];
