export interface SecureStorageBackend {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

const KEYS = {
  accessToken: "selam_mobile_access_token",
  refreshToken: "selam_mobile_refresh_token",
  deviceId: "selam_mobile_device_id",
  serverUrl: "selam_mobile_server_url",
} as const;

export interface SecureTokenStorage {
  getAccessToken(): Promise<string | null>;
  getRefreshToken(): Promise<string | null>;
  saveTokens(accessToken: string, refreshToken: string): Promise<void>;
  clearTokens(): Promise<void>;
  getOrCreateDeviceId(prefix?: string): Promise<string>;
  getServerUrl(): Promise<string | null>;
  setServerUrl(url: string): Promise<void>;
}

async function loadExpoSecureStore(): Promise<SecureStorageBackend> {
  // Dynamically resolved so non-RN Node integration tests can supply an injected Keystore mock.
  const mod = (await import("expo-secure-store")) as unknown as SecureStorageBackend;
  return mod;
}

export function createInMemorySecureBackend(): SecureStorageBackend {
  const store = new Map<string, string>();
  return {
    async getItemAsync(key: string) {
      return store.get(key) ?? null;
    },
    async setItemAsync(key: string, value: string) {
      store.set(key, value);
    },
    async deleteItemAsync(key: string) {
      store.delete(key);
    },
  };
}

export function createSecureTokenStorage(backend?: SecureStorageBackend): SecureTokenStorage {
  let resolvedBackend: SecureStorageBackend | null = backend ?? null;

  async function getBackend(): Promise<SecureStorageBackend> {
    if (!resolvedBackend) {
      resolvedBackend = await loadExpoSecureStore();
    }
    return resolvedBackend;
  }

  return {
    async getAccessToken() {
      return (await getBackend()).getItemAsync(KEYS.accessToken);
    },
    async getRefreshToken() {
      return (await getBackend()).getItemAsync(KEYS.refreshToken);
    },
    async saveTokens(accessToken: string, refreshToken: string) {
      const store = await getBackend();
      await store.setItemAsync(KEYS.accessToken, accessToken);
      await store.setItemAsync(KEYS.refreshToken, refreshToken);
    },
    async clearTokens() {
      const store = await getBackend();
      await store.deleteItemAsync(KEYS.accessToken);
      await store.deleteItemAsync(KEYS.refreshToken);
    },
    async getOrCreateDeviceId(prefix = "mob") {
      const store = await getBackend();
      const existing = await store.getItemAsync(KEYS.deviceId);
      if (existing && existing.length >= 8) {
        return existing;
      }
      const generated =
        typeof globalThis.crypto?.randomUUID === "function"
          ? `${prefix}-${globalThis.crypto.randomUUID()}`
          : `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      await store.setItemAsync(KEYS.deviceId, generated);
      return generated;
    },
    async getServerUrl() {
      return (await getBackend()).getItemAsync(KEYS.serverUrl);
    },
    async setServerUrl(url: string) {
      const normalized = url.trim().replace(/\/+$/, "");
      const store = await getBackend();
      if (!normalized) {
        await store.deleteItemAsync(KEYS.serverUrl);
      } else {
        await store.setItemAsync(KEYS.serverUrl, normalized);
      }
    },
  };
}
