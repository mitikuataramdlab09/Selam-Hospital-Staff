import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { AuthUser, SessionItem, SuperAdminSecurityOverview } from "../types/auth";
import {
  MobileAuthClient,
  STRICT_PASSWORD_HINT,
  validateStrictLowercasePassword,
} from "../services/authApi";

interface Props {
  client: MobileAuthClient;
  user: AuthUser;
  onPasswordChanged: (notice: string) => void;
  onSignedOut: (notice: string) => void;
}

export const SecurityAndSessionsScreen: React.FC<Props> = ({
  client,
  user,
  onPasswordChanged,
  onSignedOut,
}) => {
  const [loading, setLoading] = useState(true);
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [overview, setOverview] = useState<SuperAdminSecurityOverview | null>(null);
  const [message, setMessage] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Password Change state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [savingPw, setSavingPw] = useState(false);

  const loadData = async () => {
    setLoading(true);
    try {
      if (user.is_super_admin && !user.must_change_password) {
        const ov = await client.getSuperAdminSecurityOverview();
        setOverview(ov);
        setSessions(ov.active_sessions);
      } else {
        setSessions(await client.getSessions());
      }
    } catch (err) {
      setMessage({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to load connected devices.",
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [user.id, user.must_change_password]);

  const handleRevokeOne = async (session: SessionItem) => {
    setMessage(null);
    try {
      const res = await client.revokeSession(session.session_id);
      if (res.is_current) {
        onSignedOut("Signed out from this mobile device.");
        return;
      }
      setMessage({ type: "ok", text: `Signed out "${session.device_name}".` });
      await loadData();
    } catch (err) {
      setMessage({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to revoke session.",
      });
    }
  };

  const handleRevokeOthers = async () => {
    setMessage(null);
    try {
      const res = await client.revokeAllOtherSessions();
      setMessage({
        type: "ok",
        text: `${res.message} (${res.revoked_count} token(s) revoked).`,
      });
      await loadData();
    } catch (err) {
      setMessage({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to revoke other devices.",
      });
    }
  };

  const handleChangePassword = async () => {
    setMessage(null);
    const pwErr = validateStrictLowercasePassword(newPassword);
    if (pwErr) {
      setMessage({ type: "err", text: pwErr });
      return;
    }
    if (newPassword !== confirmPassword) {
      setMessage({ type: "err", text: "New password and confirmation do not match." });
      return;
    }
    setSavingPw(true);
    try {
      const res = await client.changePassword({
        currentPassword,
        newPassword,
        confirmPassword,
        isSuperAdmin: user.is_super_admin,
      });
      onPasswordChanged(res.message);
    } catch (err) {
      setMessage({
        type: "err",
        text: err instanceof Error ? err.message : "Password update failed.",
      });
    } finally {
      setSavingPw(false);
    }
  };

  const handleSingleDeviceLogout = async () => {
    await client.logout(false);
    onSignedOut("Signed out of this mobile device only. Other logged-in devices stay active.");
  };

  const otherActiveCount = sessions.filter((s) => s.status === "active" && !s.is_current).length;

  return (
    <ScrollView contentContainerStyle={styles.container}>
      {message && (
        <View style={[styles.banner, message.type === "ok" ? styles.okBanner : styles.errBanner]}>
          <Text style={message.type === "ok" ? styles.okText : styles.errText}>{message.text}</Text>
        </View>
      )}

      {/* Account Overview */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Account Security Status</Text>
        <Text style={styles.metaText}>Username: {user.username}</Text>
        <Text style={styles.metaText}>Role: {user.role_name}</Text>
        <Text style={styles.metaText}>Status: {user.is_active ? "Active" : "Inactive"}</Text>
        {overview && (
          <Text style={styles.metaText}>
            MFA: {overview.mfa.mfa_enabled ? "Enabled (Authenticator TOTP)" : "Disabled"}
          </Text>
        )}
        <TouchableOpacity onPress={handleSingleDeviceLogout} style={styles.logoutDeviceBtn}>
          <Text style={styles.logoutDeviceText}>Sign Out This Mobile Device Only</Text>
        </TouchableOpacity>
      </View>

      {/* Active Sessions */}
      {!user.must_change_password && (
        <View style={styles.card}>
          <View style={styles.headerRow}>
            <Text style={styles.sectionTitle}>Active Sessions & Devices</Text>
            <TouchableOpacity onPress={loadData}>
              <Text style={styles.linkText}>Refresh</Text>
            </TouchableOpacity>
          </View>
          {otherActiveCount > 0 && (
            <TouchableOpacity onPress={handleRevokeOthers} style={styles.revokeAllBtn}>
              <Text style={styles.revokeAllText}>
                Log Out All Other Devices ({otherActiveCount})
              </Text>
            </TouchableOpacity>
          )}
          {loading ? (
            <ActivityIndicator size="small" color="#0D9488" style={{ marginTop: 12 }} />
          ) : sessions.length === 0 ? (
            <Text style={styles.mutedText}>No session records available.</Text>
          ) : (
            sessions.map((s) => (
              <View key={s.session_id} style={styles.sessionRow}>
                <View style={styles.sessionInfo}>
                  <Text style={styles.deviceName}>
                    {s.device_name} {s.is_current ? "(This Device)" : ""}
                  </Text>
                  <Text style={styles.deviceMeta}>
                    {s.platform} · {s.status.toUpperCase()} · IP {s.ip_address || "unknown"}
                  </Text>
                </View>
                {s.status === "active" && (
                  <TouchableOpacity
                    onPress={() => handleRevokeOne(s)}
                    style={styles.revokeBtn}
                  >
                    <Text style={styles.revokeBtnText}>
                      {s.is_current ? "Sign Out" : "Revoke"}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            ))
          )}
        </View>
      )}

      {/* Password Change */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Change Password</Text>
        <Text style={styles.mutedText}>{STRICT_PASSWORD_HINT}</Text>

        <Text style={styles.label}>Current Password</Text>
        <TextInput
          value={currentPassword}
          onChangeText={setCurrentPassword}
          secureTextEntry={!showPasswords}
          autoCapitalize="none"
          placeholder="Current password"
          style={styles.input}
        />

        <Text style={styles.label}>New Password</Text>
        <TextInput
          value={newPassword}
          onChangeText={setNewPassword}
          secureTextEntry={!showPasswords}
          autoCapitalize="none"
          placeholder="8–12 lowercase letters (a–z)"
          style={styles.input}
        />

        <Text style={styles.label}>Confirm New Password</Text>
        <TextInput
          value={confirmPassword}
          onChangeText={setConfirmPassword}
          secureTextEntry={!showPasswords}
          autoCapitalize="none"
          placeholder="Confirm new password"
          style={styles.input}
        />

        <TouchableOpacity
          onPress={() => setShowPasswords((v) => !v)}
          style={styles.toggleRow}
        >
          <Text style={styles.linkText}>{showPasswords ? "Hide Passwords" : "Show Passwords"}</Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={handleChangePassword}
          disabled={savingPw}
          style={styles.primaryBtn}
        >
          <Text style={styles.primaryBtnText}>
            {savingPw ? "Updating..." : "Update Password Across All Devices"}
          </Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { padding: 16, paddingBottom: 36 },
  card: {
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    padding: 16,
    marginBottom: 14,
  },
  banner: { borderRadius: 10, borderWidth: 1, padding: 12, marginBottom: 12 },
  okBanner: { backgroundColor: "#ECFDF5", borderColor: "#A7F3D0" },
  errBanner: { backgroundColor: "#FEF2F2", borderColor: "#FECACA" },
  okText: { color: "#065F46", fontSize: 12, fontWeight: "600" },
  errText: { color: "#B91C1C", fontSize: 12, fontWeight: "600" },
  headerRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  sectionTitle: { fontSize: 15, fontWeight: "700", color: "#0F172A", marginBottom: 6 },
  metaText: { fontSize: 13, color: "#334155", marginTop: 3 },
  mutedText: { fontSize: 12, color: "#64748B", marginTop: 4 },
  linkText: { fontSize: 12, fontWeight: "700", color: "#0D9488" },
  logoutDeviceBtn: {
    marginTop: 12,
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: "center",
  },
  logoutDeviceText: { fontSize: 13, fontWeight: "700", color: "#0F294A" },
  revokeAllBtn: {
    marginTop: 8,
    marginBottom: 8,
    backgroundColor: "#FEF2F2",
    borderWidth: 1,
    borderColor: "#FECACA",
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: "center",
  },
  revokeAllText: { fontSize: 12, fontWeight: "700", color: "#B91C1C" },
  sessionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: "#F1F5F9",
    gap: 8,
  },
  sessionInfo: { flex: 1 },
  deviceName: { fontSize: 13, fontWeight: "700", color: "#0F172A" },
  deviceMeta: { fontSize: 11, color: "#64748B", marginTop: 2 },
  revokeBtn: {
    borderWidth: 1,
    borderColor: "#FECACA",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  revokeBtnText: { fontSize: 11, fontWeight: "700", color: "#DC2626" },
  label: { fontSize: 12, fontWeight: "600", color: "#334155", marginTop: 10, marginBottom: 4 },
  input: {
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: "#0F172A",
  },
  toggleRow: { marginTop: 10, alignItems: "flex-end" },
  primaryBtn: {
    backgroundColor: "#0F294A",
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
    marginTop: 12,
  },
  primaryBtnText: { color: "#FFFFFF", fontSize: 13, fontWeight: "700" },
});
