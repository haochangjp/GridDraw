import "./style.css";
import * as view from "./view";
import { App } from "./controller";
import { exportPngBlob, exportSvg, importSvg } from "./io";
import { version } from "../package.json";

// ツールバー左端にアプリ名とバージョンを表示する（package.json が唯一の出所。0.19.0 → v0.19、0.19.1 → v0.19.1）
document.getElementById("app-title")!.textContent = `GridDraw v${version.replace(/\.0$/, "")}`;

view.init();
const app = new App();
app.attach();

// 動作検証・デバッグ用フック（コンソールから叩ける）
(window as unknown as Record<string, unknown>).__griddraw = {
  app,
  exportCurrentSvg: () => exportSvg(app.doc),
  exportPngBlob,
  exportSvg,
  importSvg,
  render: () => view.render(app), // rAF を待たず同期描画（検証用）
};
