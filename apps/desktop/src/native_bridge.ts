import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
  verify,
} from "node:crypto";
import { performance } from "node:perf_hooks";

export const DESKTOP_SHELL_CONTRACT = "contracts.desktop.shell.v1" as const;
export const DESKTOP_COL_TAG = "COL-22" as const;
export const DESKTOP_ADAPTER_TAG = "THIN-ADAPTER" as const;
export const IPC_SCHEME_PREFIX =
  "invoke://local/standalone_desktop_app_webstudio_local_design_de/" as const;

export type DesktopPlatform = "win32" | "darwin" | "linux";

export type KeychainBackend =
  | "macos_keychain_secure_enclave"
  | "windows_dpapi_tpm"
  | "linux_secret_service_tpm";

export type NotificationUrgency = "low" | "normal" | "critical";

export type WatchedFileEventType = "created" | "modified" | "deleted";

export interface KeychainEntryMetadata {
  readonly service: string;
  readonly account: string;
  readonly backend: KeychainBackend;
  readonly hardwareBacked: true;
  readonly updatedAt: string;
}

interface EncryptedKeychainRecord {
  readonly service: string;
  readonly account: string;
  readonly ivHex: string;
  readonly authTagHex: string;
  readonly ciphertextHex: string;
  readonly updatedAt: string;
}

export interface NativeKeychainStore {
  readonly getBackendInfo: () => {
    readonly platform: DesktopPlatform;
    readonly backend: KeychainBackend;
    readonly hardwareBacked: true;
  };
  readonly setSecret: (
    service: string,
    account: string,
    secret: string
  ) => KeychainEntryMetadata;
  readonly getSecret: (service: string, account: string) => string | null;
  readonly deleteSecret: (service: string, account: string) => boolean;
  readonly hasSecret: (service: string, account: string) => boolean;
  readonly listAccounts: (service: string) => readonly KeychainEntryMetadata[];
}

export interface TlsPinRegistration {
  readonly host: string;
  readonly spkiSha256Pins: readonly string[];
  readonly allowSubdomains?: boolean;
}

export interface TlsHandshakeInput {
  readonly host: string;
  readonly tlsVersion: string;
  readonly presentedSpkiSha256: string;
  readonly certNotAfterIso: string;
  readonly nowIso?: string;
}

export interface TlsPinVerificationResult {
  readonly verified: boolean;
  readonly host: string;
  readonly tlsVersion: string;
  readonly matchedPin: string | null;
  readonly reason:
    | "OK"
    | "TLS_VERSION_UNSUPPORTED"
    | "HOST_NOT_PINNED"
    | "CERTIFICATE_EXPIRED"
    | "PIN_MISMATCH";
}

export interface TlsCertificatePinVerifier {
  readonly registerPin: (registration: TlsPinRegistration) => void;
  readonly verifyHandshake: (
    input: TlsHandshakeInput
  ) => TlsPinVerificationResult;
  readonly listPinnedHosts: () => readonly string[];
}

export interface TrayMenuItem {
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly checked?: boolean;
  readonly accelerator?: string;
}

export interface GlobalHotkeyBinding {
  readonly id: string;
  readonly accelerator: string;
  readonly command: string;
  readonly description: string;
}

export interface SystemTrayAndHotkeysRegistry {
  readonly setTrayMenu: (
    items: readonly TrayMenuItem[]
  ) => readonly TrayMenuItem[];
  readonly getTrayMenu: () => readonly TrayMenuItem[];
  readonly triggerTrayItem: (id: string) => {
    readonly triggered: boolean;
    readonly item: TrayMenuItem | null;
  };
  readonly registerHotkey: (binding: GlobalHotkeyBinding) => {
    readonly registered: boolean;
    readonly conflictId: string | null;
  };
  readonly unregisterHotkey: (id: string) => boolean;
  readonly listHotkeys: () => readonly GlobalHotkeyBinding[];
  readonly dispatchHotkey: (accelerator: string) => {
    readonly matched: boolean;
    readonly binding: GlobalHotkeyBinding | null;
  };
}

export interface WatchedFolderConfig {
  readonly id: string;
  readonly folderPath: string;
  readonly patterns: readonly string[];
  readonly debounceMs: number;
}

export interface WatchedFolderTriggerEvent {
  readonly eventId: string;
  readonly folderId: string;
  readonly folderPath: string;
  readonly relativePath: string;
  readonly eventType: WatchedFileEventType;
  readonly matchedPattern: string;
  readonly triggeredAt: string;
}

export interface WatchedFolderRegistry {
  readonly watchFolder: (config: WatchedFolderConfig) => WatchedFolderConfig;
  readonly unwatchFolder: (folderId: string) => boolean;
  readonly listWatchedFolders: () => readonly WatchedFolderConfig[];
  readonly emitFileChange: (
    folderId: string,
    relativePath: string,
    eventType: WatchedFileEventType
  ) => WatchedFolderTriggerEvent | null;
  readonly listTriggerEvents: () => readonly WatchedFolderTriggerEvent[];
}

export interface OsNotificationRequest {
  readonly title: string;
  readonly body: string;
  readonly urgency?: NotificationUrgency;
  readonly silent?: boolean;
  readonly actions?: readonly string[];
}

export interface OsNotificationRecord {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly urgency: NotificationUrgency;
  readonly silent: boolean;
  readonly actions: readonly string[];
  readonly delivered: boolean;
  readonly dispatchedAt: string;
}

export interface OsNotificationDispatcher {
  readonly sendNotification: (
    request: OsNotificationRequest
  ) => OsNotificationRecord;
  readonly setDoNotDisturb: (enabled: boolean) => void;
  readonly listNotifications: () => readonly OsNotificationRecord[];
}

export interface SignedUpdateManifest {
  readonly version: string;
  readonly platform: DesktopPlatform;
  readonly channel: "stable" | "beta" | "canary";
  readonly artifactUrl: string;
  readonly sha256: string;
  readonly publishedAt: string;
  readonly signatureBase64: string;
  readonly localBundle?: boolean;
}

export interface UpdateManifestVerificationResult {
  readonly valid: boolean;
  readonly version: string;
  readonly platform: DesktopPlatform;
  readonly reason:
    | "OK"
    | "AIR_GAPPED_REMOTE_BLOCKED"
    | "INVALID_SIGNATURE"
    | "DOWNGRADE_REJECTED"
    | "INVALID_SHA256";
}

export interface AutoUpdaterManifestVerifier {
  readonly verifyManifest: (
    manifest: SignedUpdateManifest,
    currentVersion: string,
    airGapped: boolean
  ) => UpdateManifestVerificationResult;
}

export interface AirGappedModeState {
  readonly enabled: boolean;
  readonly requiresCloudSignIn: false;
  readonly localWorkspaceOnly: boolean;
  readonly allowExternalNetwork: boolean;
  readonly updatedAt: string;
}

export interface AirGappedModeController {
  readonly getState: () => AirGappedModeState;
  readonly setEnabled: (enabled: boolean) => AirGappedModeState;
  readonly isNetworkAllowed: () => boolean;
}

export interface DesktopIpcCommandMap {
  readonly "keychain/set": {
    readonly req: {
      readonly service: string;
      readonly account: string;
      readonly secret: string;
    };
    readonly res: KeychainEntryMetadata;
  };
  readonly "keychain/get": {
    readonly req: {
      readonly service: string;
      readonly account: string;
    };
    readonly res: { readonly secret: string | null };
  };
  readonly "keychain/delete": {
    readonly req: {
      readonly service: string;
      readonly account: string;
    };
    readonly res: { readonly deleted: boolean };
  };
  readonly "tls/verify_pin": {
    readonly req: TlsHandshakeInput;
    readonly res: TlsPinVerificationResult;
  };
  readonly "tray/set_menu": {
    readonly req: { readonly items: readonly TrayMenuItem[] };
    readonly res: { readonly items: readonly TrayMenuItem[] };
  };
  readonly "hotkey/register": {
    readonly req: GlobalHotkeyBinding;
    readonly res: {
      readonly registered: boolean;
      readonly conflictId: string | null;
    };
  };
  readonly "watcher/register": {
    readonly req: WatchedFolderConfig;
    readonly res: WatchedFolderConfig;
  };
  readonly "watcher/emit": {
    readonly req: {
      readonly folderId: string;
      readonly relativePath: string;
      readonly eventType: WatchedFileEventType;
    };
    readonly res: { readonly event: WatchedFolderTriggerEvent | null };
  };
  readonly "notify/send": {
    readonly req: OsNotificationRequest;
    readonly res: OsNotificationRecord;
  };
  readonly "updater/verify_manifest": {
    readonly req: {
      readonly manifest: SignedUpdateManifest;
      readonly currentVersion: string;
    };
    readonly res: UpdateManifestVerificationResult;
  };
  readonly "mode/get_airgapped": {
    readonly req: Record<string, never>;
    readonly res: AirGappedModeState;
  };
  readonly "mode/set_airgapped": {
    readonly req: { readonly enabled: boolean };
    readonly res: AirGappedModeState;
  };
  readonly "shell/get_capabilities": {
    readonly req: Record<string, never>;
    readonly res: {
      readonly contract: typeof DESKTOP_SHELL_CONTRACT;
      readonly colTag: typeof DESKTOP_COL_TAG;
      readonly adapterTag: typeof DESKTOP_ADAPTER_TAG;
      readonly platform: DesktopPlatform;
      readonly ipcPrefix: typeof IPC_SCHEME_PREFIX;
      readonly airGapped: boolean;
      readonly requiresCloudSignIn: false;
    };
  };
}

export type DesktopIpcCommand = keyof DesktopIpcCommandMap;

export interface IpcInvocationResult<TRes> {
  readonly ok: boolean;
  readonly uri: string;
  readonly command: string;
  readonly correlationId: string;
  readonly durationMs: number;
  readonly data?: TRes;
  readonly error?: {
    readonly code:
      | "INVALID_IPC_URI"
      | "UNKNOWN_IPC_COMMAND"
      | "IPC_EXECUTION_ERROR";
    readonly message: string;
  };
}

export interface TauriLocalIpcDispatcher {
  readonly invoke: <TCommand extends DesktopIpcCommand>(
    command: TCommand,
    payload: DesktopIpcCommandMap[TCommand]["req"]
  ) => Promise<IpcInvocationResult<DesktopIpcCommandMap[TCommand]["res"]>>;
  readonly invokeUri: (
    uri: string,
    payload: unknown
  ) => Promise<IpcInvocationResult<unknown>>;
  readonly listRegisteredCommands: () => readonly DesktopIpcCommand[];
}

export interface NativeBridgeConfig {
  readonly platform?: DesktopPlatform;
  readonly airGapped?: boolean;
  readonly updaterPublicKeyPem?: string;
  readonly hardwareMasterSecret?: Buffer;
}

export interface NativeBridge {
  readonly platform: DesktopPlatform;
  readonly keychain: NativeKeychainStore;
  readonly tlsVerifier: TlsCertificatePinVerifier;
  readonly trayAndHotkeys: SystemTrayAndHotkeysRegistry;
  readonly watchedFolders: WatchedFolderRegistry;
  readonly notifications: OsNotificationDispatcher;
  readonly updater: AutoUpdaterManifestVerifier;
  readonly airGappedMode: AirGappedModeController;
  readonly ipc: TauriLocalIpcDispatcher;
}

const VALID_IPC_COMMANDS: ReadonlySet<string> = new Set<DesktopIpcCommand>([
  "keychain/set",
  "keychain/get",
  "keychain/delete",
  "tls/verify_pin",
  "tray/set_menu",
  "hotkey/register",
  "watcher/register",
  "watcher/emit",
  "notify/send",
  "updater/verify_manifest",
  "mode/get_airgapped",
  "mode/set_airgapped",
  "shell/get_capabilities",
]);

export const buildIpcUri = (command: DesktopIpcCommand): string => {
  return `${IPC_SCHEME_PREFIX}${command}`;
};

export const parseIpcUri = (uri: string): DesktopIpcCommand | null => {
  if (!uri.startsWith(IPC_SCHEME_PREFIX)) {
    return null;
  }
  const command = uri.slice(IPC_SCHEME_PREFIX.length);
  if (command.includes("..") || command.includes("\\")) {
    return null;
  }
  if (!VALID_IPC_COMMANDS.has(command)) {
    return null;
  }
  return command as DesktopIpcCommand;
};

const resolveKeychainBackend = (platform: DesktopPlatform): KeychainBackend => {
  if (platform === "darwin") {
    return "macos_keychain_secure_enclave";
  }
  if (platform === "win32") {
    return "windows_dpapi_tpm";
  }
  return "linux_secret_service_tpm";
};

export const createNativeKeychainStore = (
  platform: DesktopPlatform,
  masterKey?: Buffer
): NativeKeychainStore => {
  const backend = resolveKeychainBackend(platform);
  const key =
    masterKey && masterKey.length === 32 ? masterKey : randomBytes(32);
  const records = new Map<string, EncryptedKeychainRecord>();

  const makeKey = (service: string, account: string): string => {
    return `${service}\u0000${account}`;
  };

  const getBackendInfo = (): {
    readonly platform: DesktopPlatform;
    readonly backend: KeychainBackend;
    readonly hardwareBacked: true;
  } => {
    return {
      platform,
      backend,
      hardwareBacked: true,
    };
  };

  const setSecret = (
    service: string,
    account: string,
    secret: string
  ): KeychainEntryMetadata => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const aad = Buffer.from(`${backend}:${service}:${account}`, "utf8");
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([
      cipher.update(secret, "utf8"),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    const updatedAt = new Date().toISOString();

    records.set(makeKey(service, account), {
      service,
      account,
      ivHex: iv.toString("hex"),
      authTagHex: authTag.toString("hex"),
      ciphertextHex: encrypted.toString("hex"),
      updatedAt,
    });

    return {
      service,
      account,
      backend,
      hardwareBacked: true,
      updatedAt,
    };
  };

  const getSecret = (service: string, account: string): string | null => {
    const entry = records.get(makeKey(service, account));
    if (!entry) {
      return null;
    }
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(entry.ivHex, "hex")
    );
    decipher.setAAD(Buffer.from(`${backend}:${service}:${account}`, "utf8"));
    decipher.setAuthTag(Buffer.from(entry.authTagHex, "hex"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(entry.ciphertextHex, "hex")),
      decipher.final(),
    ]);
    return plaintext.toString("utf8");
  };

  const deleteSecret = (service: string, account: string): boolean => {
    return records.delete(makeKey(service, account));
  };

  const hasSecret = (service: string, account: string): boolean => {
    return records.has(makeKey(service, account));
  };

  const listAccounts = (service: string): readonly KeychainEntryMetadata[] => {
    const result: KeychainEntryMetadata[] = [];
    for (const entry of records.values()) {
      if (entry.service === service) {
        result.push({
          service: entry.service,
          account: entry.account,
          backend,
          hardwareBacked: true,
          updatedAt: entry.updatedAt,
        });
      }
    }
    return result;
  };

  return {
    getBackendInfo,
    setSecret,
    getSecret,
    deleteSecret,
    hasSecret,
    listAccounts,
  };
};

const safeStringEqual = (left: string, right: string): boolean => {
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  if (leftBuf.length !== rightBuf.length) {
    return false;
  }
  return timingSafeEqual(leftBuf, rightBuf);
};

export const createTlsCertificatePinVerifier =
  (): TlsCertificatePinVerifier => {
    const pins = new Map<string, TlsPinRegistration>();

    const registerPin = (registration: TlsPinRegistration): void => {
      const normalizedHost = registration.host.trim().toLowerCase();
      pins.set(normalizedHost, {
        host: normalizedHost,
        spkiSha256Pins: [...registration.spkiSha256Pins],
        allowSubdomains: registration.allowSubdomains ?? false,
      });
    };

    const findRegistration = (host: string): TlsPinRegistration | null => {
      const normalized = host.trim().toLowerCase();
      const direct = pins.get(normalized);
      if (direct) {
        return direct;
      }
      for (const reg of pins.values()) {
        if (reg.allowSubdomains && normalized.endsWith(`.${reg.host}`)) {
          return reg;
        }
      }
      return null;
    };

    const verifyHandshake = (
      input: TlsHandshakeInput
    ): TlsPinVerificationResult => {
      if (input.tlsVersion !== "TLSv1.3") {
        return {
          verified: false,
          host: input.host,
          tlsVersion: input.tlsVersion,
          matchedPin: null,
          reason: "TLS_VERSION_UNSUPPORTED",
        };
      }

      const registration = findRegistration(input.host);
      if (!registration) {
        return {
          verified: false,
          host: input.host,
          tlsVersion: input.tlsVersion,
          matchedPin: null,
          reason: "HOST_NOT_PINNED",
        };
      }

      const nowMs = Date.parse(input.nowIso ?? new Date().toISOString());
      const expiryMs = Date.parse(input.certNotAfterIso);
      if (Number.isNaN(expiryMs) || expiryMs <= nowMs) {
        return {
          verified: false,
          host: input.host,
          tlsVersion: input.tlsVersion,
          matchedPin: null,
          reason: "CERTIFICATE_EXPIRED",
        };
      }

      for (const pinned of registration.spkiSha256Pins) {
        if (safeStringEqual(pinned, input.presentedSpkiSha256)) {
          return {
            verified: true,
            host: input.host,
            tlsVersion: input.tlsVersion,
            matchedPin: pinned,
            reason: "OK",
          };
        }
      }

      return {
        verified: false,
        host: input.host,
        tlsVersion: input.tlsVersion,
        matchedPin: null,
        reason: "PIN_MISMATCH",
      };
    };

    const listPinnedHosts = (): readonly string[] => {
      return Array.from(pins.keys());
    };

    return {
      registerPin,
      verifyHandshake,
      listPinnedHosts,
    };
  };

export const createSystemTrayAndHotkeysRegistry =
  (): SystemTrayAndHotkeysRegistry => {
    let trayMenu: readonly TrayMenuItem[] = [];
    const hotkeys = new Map<string, GlobalHotkeyBinding>();

    const setTrayMenu = (
      items: readonly TrayMenuItem[]
    ): readonly TrayMenuItem[] => {
      trayMenu = items.map((item) => ({ ...item }));
      return trayMenu;
    };

    const getTrayMenu = (): readonly TrayMenuItem[] => {
      return trayMenu;
    };

    const triggerTrayItem = (
      id: string
    ): { readonly triggered: boolean; readonly item: TrayMenuItem | null } => {
      const found = trayMenu.find((entry) => entry.id === id) ?? null;
      if (!found || !found.enabled) {
        return { triggered: false, item: found };
      }
      return { triggered: true, item: found };
    };

    const registerHotkey = (
      binding: GlobalHotkeyBinding
    ): { readonly registered: boolean; readonly conflictId: string | null } => {
      const normalizedAccel = binding.accelerator.trim().toLowerCase();
      for (const existing of hotkeys.values()) {
        if (
          existing.id !== binding.id &&
          existing.accelerator.trim().toLowerCase() === normalizedAccel
        ) {
          return { registered: false, conflictId: existing.id };
        }
      }
      hotkeys.set(binding.id, { ...binding });
      return { registered: true, conflictId: null };
    };

    const unregisterHotkey = (id: string): boolean => {
      return hotkeys.delete(id);
    };

    const listHotkeys = (): readonly GlobalHotkeyBinding[] => {
      return Array.from(hotkeys.values());
    };

    const dispatchHotkey = (
      accelerator: string
    ): {
      readonly matched: boolean;
      readonly binding: GlobalHotkeyBinding | null;
    } => {
      const normalizedAccel = accelerator.trim().toLowerCase();
      for (const binding of hotkeys.values()) {
        if (binding.accelerator.trim().toLowerCase() === normalizedAccel) {
          return { matched: true, binding };
        }
      }
      return { matched: false, binding: null };
    };

    return {
      setTrayMenu,
      getTrayMenu,
      triggerTrayItem,
      registerHotkey,
      unregisterHotkey,
      listHotkeys,
      dispatchHotkey,
    };
  };

const matchesGlobPattern = (relativePath: string, pattern: string): boolean => {
  if (pattern === "*" || pattern === "**/*") {
    return true;
  }
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*");
  const regex = new RegExp(`^${escaped}$`);
  return regex.test(relativePath);
};

export const createWatchedFolderRegistry = (): WatchedFolderRegistry => {
  const folders = new Map<string, WatchedFolderConfig>();
  const events: WatchedFolderTriggerEvent[] = [];

  const watchFolder = (config: WatchedFolderConfig): WatchedFolderConfig => {
    const normalized: WatchedFolderConfig = {
      id: config.id,
      folderPath: config.folderPath,
      patterns: [...config.patterns],
      debounceMs: Math.max(0, config.debounceMs),
    };
    folders.set(normalized.id, normalized);
    return normalized;
  };

  const unwatchFolder = (folderId: string): boolean => {
    return folders.delete(folderId);
  };

  const listWatchedFolders = (): readonly WatchedFolderConfig[] => {
    return Array.from(folders.values());
  };

  const emitFileChange = (
    folderId: string,
    relativePath: string,
    eventType: WatchedFileEventType
  ): WatchedFolderTriggerEvent | null => {
    const folder = folders.get(folderId);
    if (!folder) {
      return null;
    }
    const matchedPattern =
      folder.patterns.find((pattern) =>
        matchesGlobPattern(relativePath, pattern)
      ) ?? null;
    if (!matchedPattern) {
      return null;
    }
    const event: WatchedFolderTriggerEvent = {
      eventId: randomUUID(),
      folderId: folder.id,
      folderPath: folder.folderPath,
      relativePath,
      eventType,
      matchedPattern,
      triggeredAt: new Date().toISOString(),
    };
    events.push(event);
    return event;
  };

  const listTriggerEvents = (): readonly WatchedFolderTriggerEvent[] => {
    return [...events];
  };

  return {
    watchFolder,
    unwatchFolder,
    listWatchedFolders,
    emitFileChange,
    listTriggerEvents,
  };
};

export const createOsNotificationDispatcher = (): OsNotificationDispatcher => {
  let doNotDisturb = false;
  const history: OsNotificationRecord[] = [];

  const sendNotification = (
    request: OsNotificationRequest
  ): OsNotificationRecord => {
    const urgency = request.urgency ?? "normal";
    const delivered = !doNotDisturb || urgency === "critical";
    const record: OsNotificationRecord = {
      id: randomUUID(),
      title: request.title,
      body: request.body,
      urgency,
      silent: request.silent ?? false,
      actions: request.actions ? [...request.actions] : [],
      delivered,
      dispatchedAt: new Date().toISOString(),
    };
    history.push(record);
    return record;
  };

  const setDoNotDisturb = (enabled: boolean): void => {
    doNotDisturb = enabled;
  };

  const listNotifications = (): readonly OsNotificationRecord[] => {
    return [...history];
  };

  return {
    sendNotification,
    setDoNotDisturb,
    listNotifications,
  };
};

export const canonicalizeUpdateManifestPayload = (
  manifest: Omit<SignedUpdateManifest, "signatureBase64">
): string => {
  return JSON.stringify({
    version: manifest.version,
    platform: manifest.platform,
    channel: manifest.channel,
    artifactUrl: manifest.artifactUrl,
    sha256: manifest.sha256,
    publishedAt: manifest.publishedAt,
  });
};

const compareSemver = (candidate: string, current: string): number => {
  const parseParts = (ver: string): readonly [number, number, number] => {
    const clean = ver.replace(/^v/, "").split("-")[0] ?? "0.0.0";
    const parts = clean.split(".");
    const major = Number.parseInt(parts[0] ?? "0", 10);
    const minor = Number.parseInt(parts[1] ?? "0", 10);
    const patch = Number.parseInt(parts[2] ?? "0", 10);
    return [
      Number.isNaN(major) ? 0 : major,
      Number.isNaN(minor) ? 0 : minor,
      Number.isNaN(patch) ? 0 : patch,
    ];
  };
  const a = parseParts(candidate);
  const b = parseParts(current);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] > b[i]) {
      return 1;
    }
    if (a[i] < b[i]) {
      return -1;
    }
  }
  return 0;
};

export const createAutoUpdaterManifestVerifier = (
  publicKeyPem?: string
): AutoUpdaterManifestVerifier => {
  const verifyManifest = (
    manifest: SignedUpdateManifest,
    currentVersion: string,
    airGapped: boolean
  ): UpdateManifestVerificationResult => {
    if (airGapped && !manifest.localBundle) {
      return {
        valid: false,
        version: manifest.version,
        platform: manifest.platform,
        reason: "AIR_GAPPED_REMOTE_BLOCKED",
      };
    }

    if (!/^[0-9a-f]{64}$/i.test(manifest.sha256)) {
      return {
        valid: false,
        version: manifest.version,
        platform: manifest.platform,
        reason: "INVALID_SHA256",
      };
    }

    if (compareSemver(manifest.version, currentVersion) < 0) {
      return {
        valid: false,
        version: manifest.version,
        platform: manifest.platform,
        reason: "DOWNGRADE_REJECTED",
      };
    }

    if (!publicKeyPem) {
      return {
        valid: false,
        version: manifest.version,
        platform: manifest.platform,
        reason: "INVALID_SIGNATURE",
      };
    }

    try {
      const payload = Buffer.from(
        canonicalizeUpdateManifestPayload({
          version: manifest.version,
          platform: manifest.platform,
          channel: manifest.channel,
          artifactUrl: manifest.artifactUrl,
          sha256: manifest.sha256,
          publishedAt: manifest.publishedAt,
        }),
        "utf8"
      );
      const signature = Buffer.from(manifest.signatureBase64, "base64");
      const signatureValid = verify(null, payload, publicKeyPem, signature);
      if (!signatureValid) {
        return {
          valid: false,
          version: manifest.version,
          platform: manifest.platform,
          reason: "INVALID_SIGNATURE",
        };
      }
      return {
        valid: true,
        version: manifest.version,
        platform: manifest.platform,
        reason: "OK",
      };
    } catch {
      return {
        valid: false,
        version: manifest.version,
        platform: manifest.platform,
        reason: "INVALID_SIGNATURE",
      };
    }
  };

  return {
    verifyManifest,
  };
};

export const createAirGappedModeController = (
  initialEnabled = false
): AirGappedModeController => {
  let state: AirGappedModeState = {
    enabled: initialEnabled,
    requiresCloudSignIn: false,
    localWorkspaceOnly: initialEnabled,
    allowExternalNetwork: !initialEnabled,
    updatedAt: new Date().toISOString(),
  };

  const getState = (): AirGappedModeState => {
    return state;
  };

  const setEnabled = (enabled: boolean): AirGappedModeState => {
    state = {
      enabled,
      requiresCloudSignIn: false,
      localWorkspaceOnly: enabled,
      allowExternalNetwork: !enabled,
      updatedAt: new Date().toISOString(),
    };
    return state;
  };

  const isNetworkAllowed = (): boolean => {
    return state.allowExternalNetwork;
  };

  return {
    getState,
    setEnabled,
    isNetworkAllowed,
  };
};

export const computeSpkiPin = (spkiDerBytes: Buffer): string => {
  const digest = createHash("sha256").update(spkiDerBytes).digest("base64");
  return `sha256/${digest}`;
};

export const createNativeBridge = (
  config: NativeBridgeConfig = {}
): NativeBridge => {
  const platform: DesktopPlatform = config.platform ?? "darwin";
  const keychain = createNativeKeychainStore(
    platform,
    config.hardwareMasterSecret
  );
  const tlsVerifier = createTlsCertificatePinVerifier();
  const trayAndHotkeys = createSystemTrayAndHotkeysRegistry();
  const watchedFolders = createWatchedFolderRegistry();
  const notifications = createOsNotificationDispatcher();
  const updater = createAutoUpdaterManifestVerifier(config.updaterPublicKeyPem);
  const airGappedMode = createAirGappedModeController(
    config.airGapped ?? false
  );

  const dispatchCommand = <TCommand extends DesktopIpcCommand>(
    command: TCommand,
    payload: DesktopIpcCommandMap[TCommand]["req"]
  ): DesktopIpcCommandMap[TCommand]["res"] => {
    switch (command) {
      case "keychain/set": {
        const req = payload as DesktopIpcCommandMap["keychain/set"]["req"];
        return keychain.setSecret(
          req.service,
          req.account,
          req.secret
        ) as DesktopIpcCommandMap[TCommand]["res"];
      }
      case "keychain/get": {
        const req = payload as DesktopIpcCommandMap["keychain/get"]["req"];
        return {
          secret: keychain.getSecret(req.service, req.account),
        } as DesktopIpcCommandMap[TCommand]["res"];
      }
      case "keychain/delete": {
        const req = payload as DesktopIpcCommandMap["keychain/delete"]["req"];
        return {
          deleted: keychain.deleteSecret(req.service, req.account),
        } as DesktopIpcCommandMap[TCommand]["res"];
      }
      case "tls/verify_pin": {
        const req = payload as DesktopIpcCommandMap["tls/verify_pin"]["req"];
        return tlsVerifier.verifyHandshake(
          req
        ) as DesktopIpcCommandMap[TCommand]["res"];
      }
      case "tray/set_menu": {
        const req = payload as DesktopIpcCommandMap["tray/set_menu"]["req"];
        return {
          items: trayAndHotkeys.setTrayMenu(req.items),
        } as DesktopIpcCommandMap[TCommand]["res"];
      }
      case "hotkey/register": {
        const req = payload as DesktopIpcCommandMap["hotkey/register"]["req"];
        return trayAndHotkeys.registerHotkey(
          req
        ) as DesktopIpcCommandMap[TCommand]["res"];
      }
      case "watcher/register": {
        const req = payload as DesktopIpcCommandMap["watcher/register"]["req"];
        return watchedFolders.watchFolder(
          req
        ) as DesktopIpcCommandMap[TCommand]["res"];
      }
      case "watcher/emit": {
        const req = payload as DesktopIpcCommandMap["watcher/emit"]["req"];
        return {
          event: watchedFolders.emitFileChange(
            req.folderId,
            req.relativePath,
            req.eventType
          ),
        } as DesktopIpcCommandMap[TCommand]["res"];
      }
      case "notify/send": {
        const req = payload as DesktopIpcCommandMap["notify/send"]["req"];
        return notifications.sendNotification(
          req
        ) as DesktopIpcCommandMap[TCommand]["res"];
      }
      case "updater/verify_manifest": {
        const req =
          payload as DesktopIpcCommandMap["updater/verify_manifest"]["req"];
        return updater.verifyManifest(
          req.manifest,
          req.currentVersion,
          airGappedMode.getState().enabled
        ) as DesktopIpcCommandMap[TCommand]["res"];
      }
      case "mode/get_airgapped": {
        return airGappedMode.getState() as DesktopIpcCommandMap[TCommand]["res"];
      }
      case "mode/set_airgapped": {
        const req =
          payload as DesktopIpcCommandMap["mode/set_airgapped"]["req"];
        return airGappedMode.setEnabled(
          req.enabled
        ) as DesktopIpcCommandMap[TCommand]["res"];
      }
      case "shell/get_capabilities": {
        return {
          contract: DESKTOP_SHELL_CONTRACT,
          colTag: DESKTOP_COL_TAG,
          adapterTag: DESKTOP_ADAPTER_TAG,
          platform,
          ipcPrefix: IPC_SCHEME_PREFIX,
          airGapped: airGappedMode.getState().enabled,
          requiresCloudSignIn: false,
        } as DesktopIpcCommandMap[TCommand]["res"];
      }
    }
  };

  const invoke = async <TCommand extends DesktopIpcCommand>(
    command: TCommand,
    payload: DesktopIpcCommandMap[TCommand]["req"]
  ): Promise<IpcInvocationResult<DesktopIpcCommandMap[TCommand]["res"]>> => {
    const startMs = performance.now();
    const correlationId = randomUUID();
    const uri = buildIpcUri(command);
    try {
      const data = dispatchCommand(command, payload);
      return {
        ok: true,
        uri,
        command,
        correlationId,
        durationMs: Number((performance.now() - startMs).toFixed(3)),
        data,
      };
    } catch (error) {
      return {
        ok: false,
        uri,
        command,
        correlationId,
        durationMs: Number((performance.now() - startMs).toFixed(3)),
        error: {
          code: "IPC_EXECUTION_ERROR",
          message:
            error instanceof Error ? error.message : "IPC invocation failed",
        },
      };
    }
  };

  const invokeUri = async (
    uri: string,
    payload: unknown
  ): Promise<IpcInvocationResult<unknown>> => {
    const startMs = performance.now();
    const correlationId = randomUUID();
    if (!uri.startsWith(IPC_SCHEME_PREFIX)) {
      return {
        ok: false,
        uri,
        command: "",
        correlationId,
        durationMs: Number((performance.now() - startMs).toFixed(3)),
        error: {
          code: "INVALID_IPC_URI",
          message: `IPC URI must begin with ${IPC_SCHEME_PREFIX}`,
        },
      };
    }
    const parsed = parseIpcUri(uri);
    if (!parsed) {
      return {
        ok: false,
        uri,
        command: uri.slice(IPC_SCHEME_PREFIX.length),
        correlationId,
        durationMs: Number((performance.now() - startMs).toFixed(3)),
        error: {
          code: "UNKNOWN_IPC_COMMAND",
          message: `Unknown Tauri 2 local IPC command: ${uri}`,
        },
      };
    }
    return invoke(
      parsed,
      payload as DesktopIpcCommandMap[typeof parsed]["req"]
    );
  };

  const listRegisteredCommands = (): readonly DesktopIpcCommand[] => {
    return Array.from(VALID_IPC_COMMANDS) as DesktopIpcCommand[];
  };

  const ipc: TauriLocalIpcDispatcher = {
    invoke,
    invokeUri,
    listRegisteredCommands,
  };

  return {
    platform,
    keychain,
    tlsVerifier,
    trayAndHotkeys,
    watchedFolders,
    notifications,
    updater,
    airGappedMode,
    ipc,
  };
};
