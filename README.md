# Lumina HDR

[Open Lumina HDR](https://ventus34.github.io/lumina-hdr/)

Preview HDR screenshots and convert them to a format you can share. Lumina runs in your browser and keeps your images on your device. It was built to open JPEG XR screenshots from the Xbox app and HDR AVIF screenshots from Steam.

## Open, adjust, download

1. **Open images or a folder.** Lumina accepts JPEG XR, AVIF, OpenEXR, Radiance HDR, PNG, JPEG and WebP. Open multiple files to switch between them in the thumbnail strip.
2. **Adjust the result if needed.** Auto uses ACES Filmic for decoded HDR and a linear curve for SDR. Adjust exposure, SDR contrast and saturation directly. More adjustments and saved settings are available in the side panel. Enable **Compare** to put the clamped SDR reference beside the result.
3. **Choose a format and download.** Save the current image or download all open images in one ZIP. The same adjustments and format apply to each file in the set. The ZIP includes the files that converted successfully and the app lists any warnings or skipped files. You can cancel an export in progress.

| Output | Formats |
| --- | --- |
| SDR | 8-bit or 16-bit PNG, JPEG, WebP |
| HDR | 16-bit PNG (PQ, HLG, or linear Rec.709), Radiance HDR (RGBE) |

**Export options** contains compression quality, transparency and the option to use original Radiance pixel values when the chosen format supports those controls. Tone mapping, contrast and gamma apply to SDR output.

## HDR and color

Lumina reports source dimensions, bit depth and decoder warnings alongside the image. Reported peak brightness for images with relative values is an estimate based on the selected reference white. The optional HDR preview requires a browser with Rec.2100 PQ drawing-buffer support and a display with HDR enabled. Import and conversion also work without WebGL2.

Lumina reopens its PQ, HLG and linear HDR PNG exports using the recorded luminance calibration. Linear PNG and Radiance exports carry Lumina's calibration and other programs may use their own reference white. **Original pixel values** in Radiance export preserves the relative values or absolute scale of the decoded source.

Floating-point JPEG XR uses scRGB, where 1.0 corresponds to 80 nits. Lumina warns when a file contains an embedded ICC profile or an alpha channel that the decoder cannot read. These JPEG XR images load as opaque with their RGB values preserved. Premultiplied JPEG XR that requires unavailable alpha is rejected.

OpenEXR import converts premultiplied colors to straight alpha. Choose **Flatten on white** to include additive EXR color at zero alpha when compositing.

---

## 🛠️ Tech Stack & Used Libraries

Lumina HDR is built as a modern, zero-install client-side web application. It runs entirely in your browser without uploading files to any external server.

### Core Technologies
* **HTML5 & Vanilla Javascript (ES Modules):** Application shell and business logic.
* **WebGL2:** Real-time image rendering, tone mapping and split-screen comparison.
* **Vite:** High-performance local development environment and build tool.

### Dependency Libraries
* **[`@jsquash/avif`](https://github.com/jamsinclair/jSquash/tree/main/packages/avif)** (v2.1.1) — WebAssembly AVIF decoding with high-bit-depth samples for PQ/HLG imports. *License: Apache-2.0*
* **[`fflate`](https://github.com/101arrowz/fflate)** — ZIP export and ZIP/PXR24 decompression for the scanline OpenEXR reader. *License: MIT*
* **[`parse-exr`](https://github.com/dmnsgn/parse-exr)** (v1.0.2) — Backend for tiled images and other supported OpenEXR compression modes. Some combinations of mixed channel widths require ZIP compression. *License: MIT*
* **[`jpegxr`](https://github.com/brion/jpegxr)** (v0.3.0) — WebAssembly port of the JPEG XR reference library (`jxrlib`), used to decode `.jxr` screenshots (such as those captured by Windows HDR). *License: BSD-3-Clause*
* **[`vite`](https://github.com/vitejs/vite)** and **[`vite-plugin-singlefile`](https://github.com/richardtallent/vite-plugin-singlefile)** — Development server and standalone HTML build tooling.
* **[`eslint`](https://github.com/eslint/eslint)** — Static checks for JavaScript source, tests and build scripts.

The generated HTML embeds the runtime dependencies' license texts in the `third-party-notices` template, including the portable distribution.

---

## 🚀 Getting Started

### Prerequisites
Use Node.js 24 LTS or newer. The repository targets Node 24 in `.nvmrc` and declares `>=24.19.0` in `package.json`.

### Installation
1. Clone the repository to your local machine:
   ```bash
   git clone https://github.com/ventus34/lumina-hdr.git
   cd lumina-hdr
   ```
2. Install dependencies:
   ```bash
   npm ci
   ```

### Running Locally
Start the development server:
```bash
npm run dev
```
Open the local server URL (usually `http://localhost:5173`) in your browser to run the app.

### Checks

Run the same checks used in continuous integration:

```bash
npm run check
npm run audit
```

The browser suite uses a temporary Chrome profile. Install Chrome or set `CHROME_BIN` to a Chromium executable, then run:

```bash
npm run build
npm run test:browser
```

### Portable HTML build

```bash
npm run build
```

Open the generated `dist/index.html` in your browser to use Lumina offline with your own files. The single HTML file embeds the application and its runtime dependencies.

`dist/` is generated and ignored by Git. The published Pages entry point, `docs/index.html`, remains tracked alongside its example dataset.

### GitHub Pages build

```bash
npm run build:pages
```

This builds into an isolated `dist/pages/` directory, validates `docs/examples/examples.json` and every referenced file, then copies the single HTML file to `docs/index.html` with the repository subpath configured for GitHub Pages. It serves the existing `docs/examples/` directory in place and does not duplicate or rewrite the example images. If the optional dataset is absent, the build succeeds with local file import available from the start screen.

`npm run dev` uses the same manifest and example files from `docs/examples/`. The start screen loads an example when you choose one.

A full Git clone includes the example dataset.

---

## 📜 Acknowledgements & Third-Party Credits

The project started with Antigravity and Gemini 3.5 Flash. The libraries, formats and research below made Lumina possible.

* **Radiance HDR (.hdr / RGBE) Format:** Developed by Greg Ward. The encoder and decoder in `src/decoders/rgbe.js` are custom pure-JavaScript implementations of this format.
* **JPEG XR Reference Software (`jxrlib`):** Distributed by the `jpegxr` package under BSD-3-Clause; see its repository and package metadata for details.
* **Native Browser HDR AVIF Decoding:** Uses browser image and canvas capabilities where available. Support varies by browser; the application reports when a source cannot be preserved as HDR.
* **Tone Mapping Operators:**
  * **ACES Filmic:** Krzysztof Narkowicz's fitted filmic curve; this operator is not a complete ACES color-management pipeline.
  * **Hable (Uncharted 2 Curve):** Designed by John Hable.
  * **Lottes:** Designed by Timothy Lottes.
  * **Uchimura (GT Tone Mapper):** Designed by Hajime Uchimura (Gran Turismo Sport / SEG).
  * **Reinhard:** Developed by Erik Reinhard.

---

## ⚠️ Screenshot Disclaimer

Game screenshots, titles, and related assets in `docs/examples/` belong to their respective rights holders. The manifest identifies each example. Their inclusion here does not imply endorsement or a license from those rights holders.

---

## 📄 License

This project is open-source and licensed under the **MIT License**.
