import streamDeck, {
  action,
  DialAction,
  DialDownEvent,
  DialRotateEvent,
  SingletonAction,
  TouchTapEvent,
  WillAppearEvent,
} from "@elgato/streamdeck";

export type CycleSettings = {
  followerDeviceId?: string;
  followerProfile?: string;
  pageCount?: number;
  stepsPerPage?: number;
  wrap?: boolean;
  /** If true, also page the controller deck through controllerProfile. */
  mirrorController?: boolean;
  controllerProfile?: string;
};

type PageState = {
  pages: Record<string, number>;
  accum: Record<string, number>;
};

const DEFAULTS = {
  pageCount: 3,
  stepsPerPage: 1,
  wrap: true,
};

function key(deviceId: string, profile: string): string {
  return `${deviceId}::${profile}`;
}

@action({ UUID: "com.kevinmccomas.streamdeck-sync.cycle" })
export class CycleAction extends SingletonAction<CycleSettings> {
  private async getState(): Promise<PageState> {
    const g = await streamDeck.settings.getGlobalSettings<PageState>();
    return { pages: g.pages ?? {}, accum: g.accum ?? {} };
  }

  private async setState(s: PageState): Promise<void> {
    await streamDeck.settings.setGlobalSettings(s);
  }

  private resolve(s: CycleSettings) {
    return {
      followerDeviceId: s.followerDeviceId ?? "",
      followerProfile: s.followerProfile ?? "",
      controllerProfile: s.controllerProfile ?? "",
      mirrorController: s.mirrorController ?? false,
      pageCount: Math.max(1, s.pageCount ?? DEFAULTS.pageCount),
      stepsPerPage: Math.max(1, s.stepsPerPage ?? DEFAULTS.stepsPerPage),
      wrap: s.wrap ?? DEFAULTS.wrap,
    };
  }

  private async go(deviceId: string, profile: string, pageIndex: number): Promise<void> {
    if (!deviceId || !profile) return;
    try {
      await streamDeck.profiles.switchToProfile(deviceId, profile, pageIndex);
      streamDeck.logger.info(`[sync] ${deviceId} -> ${profile}#${pageIndex}`);
    } catch (err) {
      streamDeck.logger.error(`[sync] switchToProfile failed (${deviceId}/${profile}#${pageIndex}): ${(err as Error).message}`);
    }
  }

  /** Render LCD feedback WITHOUT touching the icon slot — leaves icon customizable. */
  private async render(act: DialAction<CycleSettings>, pageIndex: number, total: number, followerName: string): Promise<void> {
    await act.setFeedback({
      title: followerName || "Sync",
      value: `Pg ${pageIndex + 1} / ${total}`,
      indicator: { value: Math.round(((pageIndex + 1) / total) * 100) },
    });
  }

  override async onWillAppear(ev: WillAppearEvent<CycleSettings>): Promise<void> {
    if (!ev.action.isDial()) return;
    const cfg = this.resolve(ev.payload.settings);
    const state = await this.getState();
    const k = key(cfg.followerDeviceId, cfg.followerProfile);
    const page = state.pages[k] ?? 0;
    const followerName = streamDeck.devices.getDeviceById(cfg.followerDeviceId)?.name ?? "—";
    await this.render(ev.action, page, cfg.pageCount, followerName);
  }

  override async onDialRotate(ev: DialRotateEvent<CycleSettings>): Promise<void> {
    const cfg = this.resolve(ev.payload.settings);
    if (!cfg.followerDeviceId || !cfg.followerProfile) {
      streamDeck.logger.warn("[sync] rotate ignored — follower not configured");
      return;
    }

    const state = await this.getState();
    const k = key(cfg.followerDeviceId, cfg.followerProfile);
    const actId = ev.action.id;

    state.accum[actId] = (state.accum[actId] ?? 0) + ev.payload.ticks;
    let delta = 0;
    while (state.accum[actId] >= cfg.stepsPerPage) { state.accum[actId] -= cfg.stepsPerPage; delta += 1; }
    while (state.accum[actId] <= -cfg.stepsPerPage) { state.accum[actId] += cfg.stepsPerPage; delta -= 1; }

    if (delta !== 0) {
      const cur = state.pages[k] ?? 0;
      let next = cur + delta;
      if (cfg.wrap) {
        next = ((next % cfg.pageCount) + cfg.pageCount) % cfg.pageCount;
      } else {
        next = Math.min(Math.max(next, 0), cfg.pageCount - 1);
      }
      if (next !== cur) {
        state.pages[k] = next;
        await this.go(cfg.followerDeviceId, cfg.followerProfile, next);
        if (cfg.mirrorController && cfg.controllerProfile) {
          const controllerId = ev.action.device.id;
          await this.go(controllerId, cfg.controllerProfile, next);
        }
      }
    }

    await this.setState(state);
    const followerName = streamDeck.devices.getDeviceById(cfg.followerDeviceId)?.name ?? "—";
    await this.render(ev.action, state.pages[k] ?? 0, cfg.pageCount, followerName);
  }

  override async onDialDown(ev: DialDownEvent<CycleSettings>): Promise<void> {
    const cfg = this.resolve(ev.payload.settings);
    if (!cfg.followerDeviceId || !cfg.followerProfile) return;

    const state = await this.getState();
    const k = key(cfg.followerDeviceId, cfg.followerProfile);
    state.pages[k] = 0;
    state.accum[ev.action.id] = 0;
    await this.setState(state);
    await this.go(cfg.followerDeviceId, cfg.followerProfile, 0);
    if (cfg.mirrorController && cfg.controllerProfile) {
      await this.go(ev.action.device.id, cfg.controllerProfile, 0);
    }
    const followerName = streamDeck.devices.getDeviceById(cfg.followerDeviceId)?.name ?? "—";
    await this.render(ev.action, 0, cfg.pageCount, followerName);
  }

  override async onTouchTap(ev: TouchTapEvent<CycleSettings>): Promise<void> {
    const cfg = this.resolve(ev.payload.settings);
    const state = await this.getState();
    const k = key(cfg.followerDeviceId, cfg.followerProfile);
    const followerName = streamDeck.devices.getDeviceById(cfg.followerDeviceId)?.name ?? "—";
    await this.render(ev.action, state.pages[k] ?? 0, cfg.pageCount, followerName);
  }
}
