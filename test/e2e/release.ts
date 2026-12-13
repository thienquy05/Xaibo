// XAIBO-PROD-792 (V1D-T04c): where the packaged build lives per OS: the dist:mac dir target, or the unpacked dir dist:linux leaves
// beside the AppImage (electron-builder names it linux-unpacked on x64, linux-<arch>-unpacked otherwise).
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const LINUX = process.platform === 'linux';
export const RELEASE = path.join(REPO, 'release');
const LINUX_DIR = path.join(RELEASE, process.arch === 'x64' ? 'linux-unpacked' : `linux-${process.arch}-unpacked`);
const MAC = path.join(RELEASE, 'mac-arm64', 'Xaibo.app', 'Contents');
export const PACKAGED = LINUX ? path.join(LINUX_DIR, 'xaibo') : path.join(MAC, 'MacOS', 'Xaibo');
export const HELPERS = LINUX ? path.join(LINUX_DIR, 'resources', 'bin') : path.join(MAC, 'Resources', 'bin');
/** Linux: xvfb-run's display for the app (E2E fixtures and the perf harness; the launch env is built from nothing). */
export const display = (): Record<string, string> => Object.fromEntries(['DISPLAY', 'XAUTHORITY'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])));
/** The binary that holds Electron's fuse wire. */
export const FUSE_BINARY = LINUX ? PACKAGED : path.join(MAC, 'Frameworks', 'Electron Framework.framework', 'Electron Framework');
