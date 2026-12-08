import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  SafeAreaView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { AuthUser } from "./src/types/auth";
import { createSecureTokenStorage } from "./src/storage/secureTokenStorage";
import { MobileAuthClient } from "./src/services/authApi";
import { LoginScreen } from "./src/screens/LoginScreen";
import { SecurityAndSessionsScreen } from "./src/screens/SecurityAndSessionsScreen";

export default function App() {
  const [initializing, setInitializing] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"home" | "security">("home");

  const client = useMemo(() => {
    const storage = createSecureTokenStorage();
    const detectedPlatform =
      Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : "mobile_web";
    const deviceName =
      Platform.OS === "ios"
        ? "Selam Mobile (iOS)"
        : Platform.OS === "android"
        ? "Selam Mobile (Android)"
        : "Selam Mobile Web";
    return new MobileAuthClient({
      storage,
      platform: detectedPlatform,
      deviceName,
      onSessionExpired: () => {
        setUser(null);
        setNotice("Your session expired or was revoked. Please sign in again.");
      },
    });
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      await client.init();
      const restored = await client.restoreLaunchSession();
      if (!active) return;
      if (restored.user) {
        setUser(restored.user);
        setActiveTab(restored.user.must_change_password ? "security" : "home");
      } else if (restored.networkError) {
        setNotice(restored.networkError);
      }
      setInitializing(false);
    })();
    return () => {
      active = false;
    };
  }, [client]);

  if (initializing) {
    return (
      <SafeAreaView style={styles.loadingScreen}>
        <StatusBar style="dark" />
        <ActivityIndicator size="large" color="#0F294A" />
        <Text style={styles.loadingText}>Restoring central session...</Text>
      </SafeAreaView>
    );
  }

  if (!user) {
    return (
      <SafeAreaView style={styles.screen}>
        <StatusBar style="dark" />
        <LoginScreen
          client={client}
          initialNotice={notice}
          onAuthenticated={(authedUser) => {
            setNotice(null);
            setUser(authedUser);
            setActiveTab(authedUser.must_change_password ? "security" : "home");
          }}
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <View>
          <Text style={styles.headerTitle}>SELAM CAFETERIA</Text>
          <Text style={styles.headerSub}>
            {user.full_name} · {user.role_name}
          </Text>
        </View>
        <TouchableOpacity
          onPress={async () => {
            await client.logout(false);
            setUser(null);
            setNotice("Signed out of this mobile device.");
          }}
          style={styles.headerSignOut}
        >
          <Text style={styles.headerSignOutText}>Sign Out</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.tabBar}>
        <TouchableOpacity
          disabled={user.must_change_password}
          onPress={() => setActiveTab("home")}
          style={[styles.tab, activeTab === "home" && styles.tabActive]}
        >
          <Text style={[styles.tabText, activeTab === "home" && styles.tabTextActive]}>
            Dashboard
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => setActiveTab("security")}
          style={[styles.tab, activeTab === "security" && styles.tabActive]}
        >
          <Text style={[styles.tabText, activeTab === "security" && styles.tabTextActive]}>
            Account & Devices
          </Text>
        </TouchableOpacity>
      </View>

      {activeTab === "home" && !user.must_change_password ? (
        <View style={styles.homeCard}>
          <Text style={styles.homeTitle}>Authenticated via Central Server</Text>
          <Text style={styles.homeBody}>
            Signed in as @{user.username} ({user.role_name}). Your session and credentials are unified with the central Selam Hospital Cafeteria system.
          </Text>
          <TouchableOpacity
            onPress={() => setActiveTab("security")}
            style={styles.manageBtn}
          >
            <Text style={styles.manageBtnText}>Manage Active Devices & Security</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <SecurityAndSessionsScreen
          client={client}
          user={user}
          onPasswordChanged={(msg) => {
            setUser(null);
            setNotice(msg);
          }}
          onSignedOut={(msg) => {
            setUser(null);
            setNotice(msg);
          }}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#F8FAFC" },
  loadingScreen: {
    flex: 1,
    backgroundColor: "#F8FAFC",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  loadingText: { fontSize: 13, color: "#475569", fontWeight: "600" },
  header: {
    backgroundColor: "#0F294A",
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  headerTitle: { color: "#FFFFFF", fontSize: 15, fontWeight: "800" },
  headerSub: { color: "#99F6E4", fontSize: 12, marginTop: 2 },
  headerSignOut: {
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.3)",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  headerSignOutText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
  tabBar: {
    flexDirection: "row",
    backgroundColor: "#FFFFFF",
    borderBottomWidth: 1,
    borderBottomColor: "#E2E8F0",
  },
  tab: { flex: 1, paddingVertical: 12, alignItems: "center" },
  tabActive: { borderBottomWidth: 2, borderBottomColor: "#0D9488" },
  tabText: { fontSize: 13, fontWeight: "600", color: "#64748B" },
  tabTextActive: { color: "#0F294A", fontWeight: "700" },
  homeCard: {
    margin: 16,
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    padding: 18,
  },
  homeTitle: { fontSize: 17, fontWeight: "700", color: "#0F172A" },
  homeBody: { fontSize: 13, color: "#475569", marginTop: 8, lineHeight: 19 },
  manageBtn: {
    marginTop: 16,
    backgroundColor: "#0D9488",
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
  },
  manageBtnText: { color: "#FFFFFF", fontSize: 13, fontWeight: "700" },
});
