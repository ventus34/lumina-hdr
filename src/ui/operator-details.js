export const OPERATOR_DETAILS = {
  0: { // Linear
    name: 'Linear / Clamp',
    desc: 'Direct mapping without color compression. Raw floating-point values above 1.0 are simply clipped to white. Provides a baseline to visualize uncompressed HDR data.',
    char: 'No highlight compression, direct clipping',
    usage: 'Scientific analysis, baseline calibration'
  },
  1: { // Reinhard
    name: 'Reinhard',
    desc: 'A classic, mathematically soft compression that scales color values based on the maximum luminance. It gently compresses highlight intensities to avoid harsh clipping, but can result in slightly desaturated colors in very bright areas.',
    char: 'Soft highlight compression, mild desaturation',
    usage: 'Red Dead Redemption 2'
  },
  2: { // ACES Filmic
    name: 'ACES Filmic',
    desc: 'A fitted ACES Filmic curve. It applies a high-contrast cinematic S-curve that preserves rich, vibrant colors and provides a natural, smooth roll-off in bright highlights. ',
    char: 'High contrast, cinematic S-curve, natural roll-off',
    usage: 'Cyberpunk 2077, Spider-Man'
  },
  3: { // Hable
    name: 'Hable',
    desc: 'Developed by John Hable for Uncharted 2. It offers precise control over dark shadows (toe) and bright highlights (shoulder). This creates a gritty, highly realistic, and punchy cinematic look.',
    char: 'Excellent shadow and highlight control, gritty tone',
    usage: 'Uncharted 2'
  },
  4: { // Lottes Filmic
    name: 'Lottes Filmic',
    desc: 'Developed by Timothy Lottes (AMD). A highly customizable film-simulation curve designed to replicate the response of analog film cameras, delivering sharp contrast, rich mids, and excellent high-luminance roll-off.',
    char: 'Analog film simulation, sharp contrast',
    usage: 'Doom Eternal, Gears of War 5'
  },
  5: { // Uchimura
    name: 'Uchimura',
    desc: 'Developed by Hajime Uchimura for Gran Turismo Sport. A reference-grade tone mapper designed to maintain exceptional detail in both extreme dark and extreme bright areas of high-contrast scenes without desaturating colors.',
    char: 'High color accuracy, reference-grade gradients',
    usage: 'Gran Turismo 7'
  }
};

// Application State
