import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  DESKTOP_API_ROUTE,
  DESKTOP_CLOUDEVENT_TYPE,
  DESKTOP_SHELL_CONTRACT,
  DESKTOP_SYNC_ENTITY,
  IPC_SCHEME_PREFIX,
  buildIpcUri,
  canonicalizeUpdateManifestPayload,
  computeSpkiPin,
  createDeltaSyncWorker,
  createEncryptedOfflineStore,
  createNativeBridge,
  handleStandaloneDesktopAction,
  handleStandaloneDesktopLoader,
  importDesignTokens,
  measureRuntimeSlaSnapshot,
  parseIpcUri,
  verifyDesktopSlaBudget,
} from "../index";

describe("R05-F39 Standalone Desktop Application", () => {
  describe("native_bridge: Tauri 2 local IPC, OS keychain, TLS 1.3 pinning, air-gapped mode", () => {
    it("dispatches typed Tauri 2 local IPC commands and rejects invalid URIs", async () => {
      const bridge = createNativeBridge({
        platform: "darwin",
        airGapped: true,
      });
      const uri = buildIpcUri("shell/get_capabilities");
      expect(uri).toBe(`${IPC_SCHEME_PREFIX}shell/get_capabilities`);
      expect(parseIpcUri(uri)).toBe("shell/get_capabilities");
      expect(
        parseIpcUri("https://evil.example/shell/get_capabilities")
      ).toBeNull();
      expect(parseIpcUri(`${IPC_SCHEME_PREFIX}../etc/passwd`)).toBeNull();

      const caps = await bridge.ipc.invoke("shell/get_capabilities", {});
      expect(caps.ok).toBe(true);
      expect(caps.data?.contract).toBe(DESKTOP_SHELL_CONTRACT);
      expect(caps.data?.airGapped).toBe(true);
      expect(caps.data?.requiresCloudSignIn).toBe(false);

      const unknown = await bridge.ipc.invokeUri(
        `${IPC_SCHEME_PREFIX}nonexistent/cmd`,
        {}
      );
      expect(unknown.ok).toBe(false);
      expect(unknown.error?.code).toBe("UNKNOWN_IPC_COMMAND");
    });

    it("stores and retrieves hardware-backed secrets via native OS keychain IPC", async () => {
      const bridge = createNativeBridge({ platform: "win32" });
      expect(bridge.keychain.getBackendInfo()).toEqual({
        platform: "win32",
        backend: "windows_dpapi_tpm",
        hardwareBacked: true,
      });

      const setRes = await bridge.ipc.invoke("keychain/set", {
        service: "webstudio.desktop",
        account: "local-vault-key",
        secret: "super-secret-offline-token-123",
      });
      expect(setRes.ok).toBe(true);
      expect(setRes.data?.hardwareBacked).toBe(true);

      const getRes = await bridge.ipc.invoke("keychain/get", {
        service: "webstudio.desktop",
        account: "local-vault-key",
      });
      expect(getRes.ok).toBe(true);
      expect(getRes.data?.secret).toBe("super-secret-offline-token-123");

      const delRes = await bridge.ipc.invoke("keychain/delete", {
        service: "webstudio.desktop",
        account: "local-vault-key",
      });
      expect(delRes.ok).toBe(true);
      expect(delRes.data?.deleted).toBe(true);
      expect(
        bridge.keychain.getSecret("webstudio.desktop", "local-vault-key")
      ).toBeNull();
    });

    it("enforces TLS 1.3 certificate pinning and rejects TLS 1.2, wrong pins, or expired certs", async () => {
      const bridge = createNativeBridge({ platform: "linux" });
      const validPin = computeSpkiPin(Buffer.from("webstudio-spki-der-v1"));
      const wrongPin = computeSpkiPin(Buffer.from("mitm-spki-der-v1"));

      bridge.tlsVerifier.registerPin({
        host: "sync.webstudio.is",
        spkiSha256Pins: [validPin],
        allowSubdomains: true,
      });

      const okRes = await bridge.ipc.invoke("tls/verify_pin", {
        host: "eu.sync.webstudio.is",
        tlsVersion: "TLSv1.3",
        presentedSpkiSha256: validPin,
        certNotAfterIso: "2030-01-01T00:00:00.000Z",
        nowIso: "2026-12-18T00:00:00.000Z",
      });
      expect(okRes.data?.verified).toBe(true);
      expect(okRes.data?.reason).toBe("OK");

      const tls12Res = bridge.tlsVerifier.verifyHandshake({
        host: "sync.webstudio.is",
        tlsVersion: "TLSv1.2",
        presentedSpkiSha256: validPin,
        certNotAfterIso: "2030-01-01T00:00:00.000Z",
        nowIso: "2026-12-18T00:00:00.000Z",
      });
      expect(tls12Res.verified).toBe(false);
      expect(tls12Res.reason).toBe("TLS_VERSION_UNSUPPORTED");

      const mismatchRes = bridge.tlsVerifier.verifyHandshake({
        host: "sync.webstudio.is",
        tlsVersion: "TLSv1.3",
        presentedSpkiSha256: wrongPin,
        certNotAfterIso: "2030-01-01T00:00:00.000Z",
        nowIso: "2026-12-18T00:00:00.000Z",
      });
      expect(mismatchRes.verified).toBe(false);
      expect(mismatchRes.reason).toBe("PIN_MISMATCH");

      const expiredRes = bridge.tlsVerifier.verifyHandshake({
        host: "sync.webstudio.is",
        tlsVersion: "TLSv1.3",
        presentedSpkiSha256: validPin,
        certNotAfterIso: "2025-01-01T00:00:00.000Z",
        nowIso: "2026-12-18T00:00:00.000Z",
      });
      expect(expiredRes.verified).toBe(false);
      expect(expiredRes.reason).toBe("CERTIFICATE_EXPIRED");
    });

    it("manages tray menu, global hotkeys, watched-folder triggers, OS notifications, and Ed25519 updater manifests", async () => {
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      const publicKeyPem = publicKey
        .export({ type: "spki", format: "pem" })
        .toString();

      const bridge = createNativeBridge({
        platform: "darwin",
        airGapped: false,
        updaterPublicKeyPem: publicKeyPem,
      });

      bridge.trayAndHotkeys.setTrayMenu([
        { id: "open", label: "Open Studio", enabled: true },
        { id: "sync", label: "Sync Now", enabled: false },
      ]);
      expect(bridge.trayAndHotkeys.triggerTrayItem("open").triggered).toBe(
        true
      );
      expect(bridge.trayAndHotkeys.triggerTrayItem("sync").triggered).toBe(
        false
      );

      const hk1 = bridge.trayAndHotkeys.registerHotkey({
        id: "quick-export",
        accelerator: "CmdOrCtrl+Shift+E",
        command: "project/export",
        description: "Export local bundle",
      });
      expect(hk1.registered).toBe(true);

      const hkConflict = bridge.trayAndHotkeys.registerHotkey({
        id: "dup-export",
        accelerator: "cmdorctrl+shift+e",
        command: "project/other",
        description: "Duplicate accelerator",
      });
      expect(hkConflict.registered).toBe(false);
      expect(hkConflict.conflictId).toBe("quick-export");

      bridge.watchedFolders.watchFolder({
        id: "tokens-dir",
        folderPath: "/Users/dev/tokens",
        patterns: ["**/*.tokens.json"],
        debounceMs: 100,
      });
      const matched = bridge.watchedFolders.emitFileChange(
        "tokens-dir",
        "brand/colors.tokens.json",
        "modified"
      );
      expect(matched).not.toBeNull();
      expect(matched?.matchedPattern).toBe("**/*.tokens.json");
      expect(
        bridge.watchedFolders.emitFileChange(
          "tokens-dir",
          "notes.txt",
          "created"
        )
      ).toBeNull();

      const notif = bridge.notifications.sendNotification({
        title: "Offline Snapshot Saved",
        body: "WAL checkpoint complete",
      });
      expect(notif.delivered).toBe(true);

      const sha256 = createHash("sha256")
        .update("webstudio-desktop-2.1.0.dmg")
        .digest("hex");
      const unsignedManifest = {
        version: "2.1.0",
        platform: "darwin" as const,
        channel: "stable" as const,
        artifactUrl: "https://releases.webstudio.is/2.1.0/webstudio.dmg",
        sha256,
        publishedAt: "2026-12-18T00:00:00.000Z",
      };
      const signatureBase64 = sign(
        null,
        Buffer.from(
          canonicalizeUpdateManifestPayload(unsignedManifest),
          "utf8"
        ),
        privateKey
      ).toString("base64");

      const validVerify = await bridge.ipc.invoke("updater/verify_manifest", {
        manifest: { ...unsignedManifest, signatureBase64 },
        currentVersion: "2.0.0",
      });
      expect(validVerify.data?.valid).toBe(true);
      expect(validVerify.data?.reason).toBe("OK");

      const tamperedVerify = await bridge.ipc.invoke(
        "updater/verify_manifest",
        {
          manifest: {
            ...unsignedManifest,
            version: "2.2.0",
            signatureBase64,
          },
          currentVersion: "2.0.0",
        }
      );
      expect(tamperedVerify.data?.valid).toBe(false);
      expect(tamperedVerify.data?.reason).toBe("INVALID_SIGNATURE");

      // Air-gapped blocks remote manifest fetch without mandatory cloud sign-in
      bridge.airGappedMode.setEnabled(true);
      const airGappedBlocked = await bridge.ipc.invoke(
        "updater/verify_manifest",
        {
          manifest: { ...unsignedManifest, signatureBase64 },
          currentVersion: "2.0.0",
        }
      );
      expect(airGappedBlocked.data?.valid).toBe(false);
      expect(airGappedBlocked.data?.reason).toBe("AIR_GAPPED_REMOTE_BLOCKED");
    });
  });

  describe("offline_store: R08 AES-256-GCM CRUD, crash-safe WAL recovery, Git, cache, preview, Figma/DTCG import", () => {
    it("encrypts records at rest with AES-256-GCM and guarantees zero data loss after abrupt power-off via WAL", () => {
      const store = createEncryptedOfflineStore({
        passphrase: "local-device-hardware-passphrase",
      });

      const saved1 = store.putRecord("tenant-a", "pages", "home", {
        title: "Landing Page",
        blocks: 12,
      });
      expect(saved1.version).toBe(1);

      const rawPage = store.getEncryptedPageRaw("tenant-a", "pages", "home");
      expect(rawPage?.algorithm).toBe("aes-256-gcm");
      expect(rawPage?.ciphertextHex).not.toContain("Landing Page");

      // Tamper detection check
      if (rawPage) {
        expect(() =>
          store.cipher.decryptJson(rawPage, "tenant-b:pages:home")
        ).toThrow("R08_AAD_MISMATCH");
      }

      store.checkpoint();

      // Write more committed records AFTER checkpoint, plus 1 uncommitted torn frame
      store.putRecord("tenant-a", "pages", "pricing", {
        title: "Pricing",
        tiers: 3,
      });
      store.putRecord("tenant-a", "pages", "home", {
        title: "Landing Page v2",
        blocks: 18,
      });
      store.stageUncommittedWriteForTest("tenant-a", "pages", "torn-draft", {
        title: "Should Be Discarded",
      });

      // Simulate abrupt power-off wiping volatile memory
      store.simulateAbruptPowerOff();
      expect(store.getRecord("tenant-a", "pages", "home")).toBeNull();
      expect(store.getRecord("tenant-a", "pages", "pricing")).toBeNull();

      // Recover from WAL: zero committed data loss, uncommitted torn frame discarded
      const report = store.recoverFromWal();
      expect(report.zeroDataLossVerified).toBe(true);
      expect(report.discardedUncommittedFrames).toBe(1);
      expect(report.recoveredRecords).toBe(2);

      const recoveredHome = store.getRecord<{ title: string; blocks: number }>(
        "tenant-a",
        "pages",
        "home"
      );
      const recoveredPricing = store.getRecord<{
        title: string;
        tiers: number;
      }>("tenant-a", "pages", "pricing");
      expect(recoveredHome?.data.title).toBe("Landing Page v2");
      expect(recoveredHome?.version).toBe(2);
      expect(recoveredPricing?.data.title).toBe("Pricing");
      expect(store.getRecord("tenant-a", "pages", "torn-draft")).toBeNull();
    });

    it("tracks local Git repo state, offline font/asset cache integrity + LRU eviction, and local preview descriptor", () => {
      const store = createEncryptedOfflineStore();

      store.git.markDirty("pages/home.json");
      store.git.stageFile("pages/home.json");
      const commit = store.git.commitLocal("Add hero section", "Designer");
      expect(commit.sha).toHaveLength(40);
      expect(store.git.getState().aheadCount).toBe(1);
      store.git.markSynced(commit.sha);
      expect(store.git.getState().aheadCount).toBe(0);

      store.assetCache.putAsset({
        assetId: "font-inter-400",
        kind: "font",
        mimeType: "font/woff2",
        content: Buffer.alloc(1024, 1),
      });
      store.assetCache.putAsset({
        assetId: "hero-svg",
        kind: "svg",
        mimeType: "image/svg+xml",
        content: Buffer.alloc(1024, 2),
      });
      expect(store.assetCache.verifyIntegrity("font-inter-400")).toBe(true);
      expect(store.assetCache.getStats().fontCount).toBe(1);
      const evicted = store.assetCache.evictLru(1024);
      expect(evicted).toBe(1);

      const preview = store.previewServer.startPreview({
        projectId: "proj-local-1",
        port: 4199,
      });
      expect(preview.baseUrl).toBe("http://127.0.0.1:4199");
      expect(preview.status).toBe("running");
      expect(store.previewServer.stopPreview()?.status).toBe("stopped");
    });

    it("imports W3C DTCG and Figma tokens into encrypted offline store", () => {
      const store = createEncryptedOfflineStore();

      const dtcgRes = importDesignTokens(store, "tenant-tokens", {
        format: "dtcg",
        document: {
          color: {
            $type: "color",
            primary: {
              $value: "#1f6feb",
              $description: "Primary brand blue",
            },
          },
          spacing: {
            md: {
              $type: "dimension",
              $value: "16px",
            },
          },
        },
      });
      expect(dtcgRes.importedCount).toBe(2);
      expect(dtcgRes.cssVariables["--ws-color-primary"]).toBe("#1f6feb");

      const figmaRes = importDesignTokens(store, "tenant-tokens", {
        format: "figma",
        document: {
          collections: [
            {
              name: "Brand",
              defaultModeId: "light",
              variables: [
                {
                  name: "surface/canvas",
                  resolvedType: "COLOR",
                  valuesByMode: {
                    light: { r: 1, g: 1, b: 1, a: 1 },
                  },
                },
              ],
            },
          ],
        },
      });
      expect(figmaRes.importedCount).toBe(1);
      expect(figmaRes.cssVariables["--ws-brand-surface-canvas"]).toBe(
        "rgba(255, 255, 255, 1)"
      );
      expect(store.listRecords("tenant-tokens", "design_tokens")).toHaveLength(
        3
      );
    });
  });

  describe("delta_sync_worker & Remix route: reconciliation, conflicts, IDOR 403, idempotency 409, CloudEvents, SLA", () => {
    it("reconciles deltas, generates conflict-diff UI items, resolves conflicts, and emits CloudEvents", () => {
      const worker = createDeltaSyncWorker();
      const actor = { actorTenantId: "tenant-1", actorUserId: "user-1" };

      worker.seedServerRecord({
        tenantId: "tenant-1",
        collection: "pages",
        recordId: "home",
        fieldPath: "hero.heading",
        seq: 5,
        value: "Remote Updated Heading",
      });

      const outcome = worker.reconcileDelta(actor, {
        device_id: "macbook-pro-1",
        tenant_id: "tenant-1",
        last_seq: 2,
        idempotencyKey: "sync-batch-001",
        pending_ops_jsonb: [
          {
            opId: "op-clean",
            recordId: "home",
            collection: "pages",
            fieldPath: "hero.subheading",
            baseSeq: 2,
            clientSeq: 3,
            baseValue: "Old sub",
            localValue: "Offline Edited Subheading",
            opType: "UPSERT",
            timestamp: "2026-12-18T00:00:00.000Z",
          },
          {
            opId: "op-conflict",
            recordId: "home",
            collection: "pages",
            fieldPath: "hero.heading",
            baseSeq: 2,
            clientSeq: 4,
            baseValue: "Original Heading",
            localValue: "Local Offline Heading",
            opType: "UPSERT",
            timestamp: "2026-12-18T00:00:01.000Z",
          },
        ],
      });

      expect(outcome.statusCode).toBe(200);
      expect(outcome.entity).toBe(DESKTOP_SYNC_ENTITY);
      expect(outcome.mode).toBe("conflict_detected");
      expect(outcome.appliedOpIds).toEqual(["op-clean"]);
      expect(outcome.conflicts).toHaveLength(1);
      expect(outcome.conflicts?.[0]?.diffLines[0]).toBe("@@ hero.heading @@");
      expect(outcome.emittedEvent?.type).toBe(DESKTOP_CLOUDEVENT_TYPE);

      // Idempotency replay returns identical response with replayed=true
      const replay = worker.reconcileDelta(actor, {
        device_id: "macbook-pro-1",
        tenant_id: "tenant-1",
        last_seq: 2,
        idempotencyKey: "sync-batch-001",
        pending_ops_jsonb: [
          {
            opId: "op-clean",
            recordId: "home",
            collection: "pages",
            fieldPath: "hero.subheading",
            baseSeq: 2,
            clientSeq: 3,
            baseValue: "Old sub",
            localValue: "Offline Edited Subheading",
            opType: "UPSERT",
            timestamp: "2026-12-18T00:00:00.000Z",
          },
          {
            opId: "op-conflict",
            recordId: "home",
            collection: "pages",
            fieldPath: "hero.heading",
            baseSeq: 2,
            clientSeq: 4,
            baseValue: "Original Heading",
            localValue: "Local Offline Heading",
            opType: "UPSERT",
            timestamp: "2026-12-18T00:00:01.000Z",
          },
        ],
      });
      expect(replay.statusCode).toBe(200);
      expect(replay.replayed).toBe(true);

      // Idempotency key reused with mutated payload => 409 conflict
      const idemConflict = worker.reconcileDelta(actor, {
        device_id: "macbook-pro-1",
        tenant_id: "tenant-1",
        last_seq: 2,
        idempotencyKey: "sync-batch-001",
        pending_ops_jsonb: [],
      });
      expect(idemConflict.statusCode).toBe(409);
      expect(idemConflict.errorCode).toBe("IDEMPOTENCY_KEY_CONFLICT");

      // Resolve conflict explicitly
      const conflictId = outcome.conflicts?.[0]?.conflictId ?? "";
      const resolved = worker.resolveConflicts(actor, {
        tenant_id: "tenant-1",
        device_id: "macbook-pro-1",
        resolutions: [
          {
            conflictId,
            strategy: "keep_local",
          },
        ],
      });
      expect(resolved.statusCode).toBe(200);
      expect(resolved.syncState?.pending_ops_jsonb).toHaveLength(0);
      expect(
        worker.getServerFieldValue("tenant-1", "pages", "home", "hero.heading")
          ?.value
      ).toBe("Local Offline Heading");
    });

    it("enforces [SES-1] ReBAC tenant isolation with IDOR 403 TENANT_ACCESS_DENIED and [SES-2] air-gapped fallback", () => {
      const worker = createDeltaSyncWorker();
      const idorAttempt = worker.reconcileDelta(
        { actorTenantId: "tenant-attacker" },
        {
          device_id: "dev-victim",
          tenant_id: "tenant-victim",
          last_seq: 0,
          pending_ops_jsonb: [],
        }
      );
      expect(idorAttempt.statusCode).toBe(403);
      expect(idorAttempt.errorCode).toBe("TENANT_ACCESS_DENIED");

      const degraded = worker.reconcileDelta(
        { actorTenantId: "tenant-airgap" },
        {
          device_id: "dev-airgap-1",
          tenant_id: "tenant-airgap",
          last_seq: 0,
          airGappedMode: true,
          pending_ops_jsonb: [
            {
              opId: "op-offline-1",
              recordId: "page-1",
              collection: "pages",
              fieldPath: "title",
              baseSeq: 0,
              clientSeq: 1,
              baseValue: null,
              localValue: "Air-Gapped Draft",
              opType: "UPSERT",
              timestamp: "2026-12-18T00:00:00.000Z",
            },
          ],
        }
      );
      expect(degraded.statusCode).toBe(200);
      expect(degraded.degradedFallback).toBe(true);
      expect(degraded.mode).toBe("air_gapped_degraded");
      expect(degraded.cloudSignInRequired).toBe(false);
      expect(degraded.syncState?.pending_ops_jsonb).toHaveLength(1);
    });

    it("verifies SLA budgets (cold launch < 1.5s, idle RAM < 180MB)", () => {
      const passSla = verifyDesktopSlaBudget({
        coldLaunchMs: 890,
        idleRamMb: 124.5,
      });
      expect(passSla.passed).toBe(true);
      expect(passSla.violations).toHaveLength(0);

      const failSla = verifyDesktopSlaBudget({
        coldLaunchMs: 1850,
        idleRamMb: 215,
      });
      expect(failSla.passed).toBe(false);
      expect(failSla.coldLaunchPassed).toBe(false);
      expect(failSla.idleRamPassed).toBe(false);
      expect(failSla.violations).toHaveLength(2);

      const runtimeSnap = measureRuntimeSlaSnapshot(420);
      expect(runtimeSnap.coldLaunchPassed).toBe(true);
    });

    it("fulfills Remix loader and action contract for /api/v2/rj_webstudio/standalone-desktop-app", async () => {
      const worker = createDeltaSyncWorker();

      // GET loader - valid tenant
      const getReq = new Request(
        `https://studio.local${DESKTOP_API_ROUTE}?tenant_id=tenant-remix&device_id=dev-remix-1`,
        {
          method: "GET",
          headers: {
            "x-actor-tenant-id": "tenant-remix",
          },
        }
      );
      const getRes = await handleStandaloneDesktopLoader(
        { request: getReq },
        worker
      );
      expect(getRes.status).toBe(200);
      const getBody = (await getRes.json()) as {
        readonly ok: boolean;
        readonly contract: string;
        readonly entity: string;
        readonly eventType: string;
      };
      expect(getBody.ok).toBe(true);
      expect(getBody.contract).toBe(DESKTOP_SHELL_CONTRACT);
      expect(getBody.entity).toBe(DESKTOP_SYNC_ENTITY);
      expect(getBody.eventType).toBe(DESKTOP_CLOUDEVENT_TYPE);

      // GET loader - IDOR 403
      const idorReq = new Request(
        `https://studio.local${DESKTOP_API_ROUTE}?tenant_id=tenant-remix&device_id=dev-remix-1`,
        {
          method: "GET",
          headers: {
            "x-actor-tenant-id": "tenant-other",
          },
        }
      );
      const idorRes = await handleStandaloneDesktopLoader(
        { request: idorReq },
        worker
      );
      expect(idorRes.status).toBe(403);

      // POST action - delta_sync
      const postReq = new Request(`https://studio.local${DESKTOP_API_ROUTE}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-tenant-id": "tenant-remix",
          "x-idempotency-key": "remix-idem-1",
        },
        body: JSON.stringify({
          action: "delta_sync",
          tenant_id: "tenant-remix",
          device_id: "dev-remix-1",
          last_seq: 0,
          pending_ops_jsonb: [
            {
              opId: "remix-op-1",
              recordId: "page-home",
              collection: "pages",
              fieldPath: "title",
              baseSeq: 0,
              clientSeq: 1,
              baseValue: null,
              localValue: "Home Desktop",
              opType: "UPSERT",
              timestamp: "2026-12-18T00:00:00.000Z",
            },
          ],
        }),
      });
      const postRes = await handleStandaloneDesktopAction(
        { request: postReq },
        worker
      );
      expect(postRes.status).toBe(200);
      const postBody = (await postRes.json()) as {
        readonly ok: boolean;
        readonly appliedOpIds: readonly string[];
        readonly emittedEvent: { readonly type: string };
      };
      expect(postBody.ok).toBe(true);
      expect(postBody.appliedOpIds).toEqual(["remix-op-1"]);
      expect(postBody.emittedEvent.type).toBe(DESKTOP_CLOUDEVENT_TYPE);

      // POST action - verify_sla
      const slaReq = new Request(`https://studio.local${DESKTOP_API_ROUTE}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-tenant-id": "tenant-remix",
        },
        body: JSON.stringify({
          action: "verify_sla",
          tenant_id: "tenant-remix",
          device_id: "dev-remix-1",
          coldLaunchMs: 950,
          idleRamMb: 140,
        }),
      });
      const slaRes = await handleStandaloneDesktopAction(
        { request: slaReq },
        worker
      );
      expect(slaRes.status).toBe(200);
      const slaBody = (await slaRes.json()) as {
        readonly ok: boolean;
        readonly sla: { readonly passed: boolean };
      };
      expect(slaBody.ok).toBe(true);
      expect(slaBody.sla.passed).toBe(true);
    });
  });
});
