import streamDeck, {
  action,
  DialAction,
  DialDownEvent,
  DialRotateEvent,
  DidReceiveSettingsEvent,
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
  /** Per-page icon data URLs, indexed by page number ("0", "1", ...). */
  pageIcons?: Record<string, string>;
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
  /** In-memory state — reads are synchronous, eliminating rotate race conditions. */
  private _state: PageState = { pages: {}, accum: {} };
  private _stateLoaded = false;

  /**
   * Load state from global settings once on first access.
   * Subsequent calls return immediately.
   */
  private async ensureStateLoaded(): Promise<void> {
    if (this._stateLoaded) return;
    const g = await streamDeck.settings.getGlobalSettings<PageState>();
    this._state = { pages: g.pages ?? {}, accum: g.accum ?? {} };
    this._stateLoaded = true;
  }

  /** Write state to global settings asynchronously (fire-and-forget). */
  private persistState(): void {
    streamDeck.settings.setGlobalSettings(this._state).catch((err) =>
      streamDeck.logger.warn(`[sync] failed to persist state: ${(err as Error).message}`)
    );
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
      pageIcons: s.pageIcons ?? {},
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

  /** Render LCD feedback. Includes per-page icon if configured. */
  private async render(
    act: DialAction<CycleSettings>,
    pageIndex: number,
    total: number,
    followerName: string,
    icons: Record<string, string>,
  ): Promise<void> {
    const icon = icons[String(pageIndex)] || "";
    await act.setFeedback({
      icon,
      deckName: followerName || "SyncDeck",
      pageNum: `${pageIndex + 1} / ${total}`,
      indicator: { value: Math.round(((pageIndex + 1) / total) * 100) },
    });
  }

  private async refresh(act: DialAction<CycleSettings>, cfg: ReturnType<typeof this.resolve>): Promise<void> {
    await this.ensureStateLoaded();
    const k = key(cfg.followerDeviceId, cfg.followerProfile);
    const page = this._state.pages[k] ?? 0;
    const followerName = streamDeck.devices.getDeviceById(cfg.followerDeviceId)?.name ?? "—";
    await this.render(act, page, cfg.pageCount, followerName, cfg.pageIcons);
  }

  override async onWillAppear(ev: WillAppearEvent<CycleSettings>): Promise<void> {
    if (!ev.action.isDial()) return;
    await this.refresh(ev.action, this.resolve(ev.payload.settings));
  }

  override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<CycleSettings>): Promise<void> {
    if (!ev.action.isDial()) return;
    await this.refresh(ev.action, this.resolve(ev.payload.settings));
  }

  override async onDialRotate(ev: DialRotateEvent<CycleSettings>): Promise<void> {
    await this.ensureStateLoaded();
    const cfg = this.resolve(ev.payload.settings);
    if (!cfg.followerDeviceId || !cfg.followerProfile) {
      streamDeck.logger.warn("[sync] rotate ignored — follower not configured");
      return;
    }

    const k = key(cfg.followerDeviceId, cfg.followerProfile);
    const actId = ev.action.id;

    this._state.accum[actId] = (this._state.accum[actId] ?? 0) + ev.payload.ticks;
    let delta = 0;
    while (this._state.accum[actId] >= cfg.stepsPerPage) { this._state.accum[actId] -= cfg.stepsPerPage; delta += 1; }
    while (this._state.accum[actId] <= -cfg.stepsPerPage) { this._state.accum[actId] += cfg.stepsPerPage; delta -= 1; }

    if (delta !== 0) {
      const cur = this._state.pages[k] ?? 0;
      let next = cur + delta;
      if (cfg.wrap) {
        next = ((next % cfg.pageCount) + cfg.pageCount) % cfg.pageCount;
      } else {
        next = Math.min(Math.max(next, 0), cfg.pageCount - 1);
      }
      if (next !== cur) {
        this._state.pages[k] = next;
        await this.go(cfg.followerDeviceId, cfg.followerProfile, next);
        if (cfg.mirrorController && cfg.controllerProfile) {
          const controllerId = ev.action.device.id;
          await this.go(controllerId, cfg.controllerProfile, next);
        }
      }
    }

    this.persistState();
    const followerName = streamDeck.devices.getDeviceById(cfg.followerDeviceId)?.name ?? "—";
    await this.render(ev.action, this._state.pages[k] ?? 0, cfg.pageCount, followerName, cfg.pageIcons);
  }

  override async onDialDown(ev: DialDownEvent<CycleSettings>): Promise<void> {
    await this.ensureStateLoaded();
    const cfg = this.resolve(ev.payload.settings);
    if (!cfg.followerDeviceId || !cfg.followerProfile) return;

    const k = key(cfg.followerDeviceId, cfg.followerProfile);
    this._state.pages[k] = 0;
    this._state.accum[ev.action.id] = 0;
    this.persistState();
    await this.go(cfg.followerDeviceId, cfg.followerProfile, 0);
    if (cfg.mirrorController && cfg.controllerProfile) {
      await this.go(ev.action.device.id, cfg.controllerProfile, 0);
    }
    const followerName = streamDeck.devices.getDeviceById(cfg.followerDeviceId)?.name ?? "—";
    await this.render(ev.action, 0, cfg.pageCount, followerName, cfg.pageIcons);
  }

  override async onTouchTap(ev: TouchTapEvent<CycleSettings>): Promise<void> {
    await this.refresh(ev.action, this.resolve(ev.payload.settings));
  }
}
