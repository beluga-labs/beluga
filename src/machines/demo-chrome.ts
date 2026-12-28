import type { ChromeScreen, ChromeView, FactoryChrome } from '../shared/factory-chrome.js';
import type { SignInTarget } from '../shared/factory.js';
import { DesktopBridge } from './desktop-bridge.js';
import { demoVnc } from './desktop/demo.js';
import net from 'node:net';

/** The demo factory's Chromes: not installed at first; once opened, signed in to Claude a moment later. With BELUGA_DEMO_VNC the window shows that screen. */

const SIGN_IN_MS = 6_000;

export class DemoChrome {
  private installed = false;
  private view: Record<SignInTarget, ChromeView> = { mine: { state: 'new' }, factory: { state: 'new' } };
  private readonly bridge = new DesktopBridge({ open: async (_id, port) => net.connect(port, '127.0.0.1') });

  constructor(private readonly changed: () => void) {}

  install(): void {
    this.installed = true;
    this.changed();
  }

  private status = (): FactoryChrome => ({ v: 1, missing: this.installed ? [] : ['Google Chrome'], mine: this.installed ? this.view.mine : { state: 'missing' }, factory: this.installed ? this.view.factory : { state: 'missing' } });

  private set(target: SignInTarget, view: ChromeView): void {
    this.view = { ...this.view, [target]: view };
    this.changed();
  }

  async call(method: string, args: readonly unknown[]): Promise<FactoryChrome | ChromeScreen> {
    const target = (args[1] ?? 'mine') as SignInTarget;
    switch (method.slice('factory.chrome.'.length)) {
      case 'open': {
        if (this.view[target].state !== 'ready') {
          this.set(target, { state: 'sign-in', on: true });
          setTimeout(() => this.set(target, { state: 'ready', on: true }), SIGN_IN_MS).unref?.();
        }
        const vnc = demoVnc();
        return { port: vnc?.port ?? 5901, password: vnc?.full ?? 'demo', ...(vnc ? { url: await this.bridge.url('demo', vnc.port) } : {}) };
      }
      case 'stop':
        this.set(target, { state: this.view[target].state });
        return this.status();
      case 'remove':
        this.set(target, { state: 'new' });
        return this.status();
      default:
        return this.status();
    }
  }
}
