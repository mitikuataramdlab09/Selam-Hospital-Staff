import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import {
  AuthUser,
  BootstrapStatusResponse,
  LoginSuccessResponse,
  MfaChallengeResponse,
} from "../types/auth";
import {
  MobileApiError,
  MobileAuthClient,
  STRICT_PASSWORD_HINT,
  validateStrictLowercasePassword,
} from "../services/authApi";

interface Props {
  client: MobileAuthClient;
  initialNotice?: string | null;
  onAuthenticated: (user: AuthUser) => void;
}

export const LoginScreen: React.FC<Props> = ({
  client,
  initialNotice,
  onAuthenticated,
}) => {
  const [portal, setPortal] = useState<"super_admin" | "staff">("super_admin");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(initialNotice || null);

  // Server connection & bootstrap check (read-only on mobile)
  const [checkingServer, setCheckingServer] = useState(true);
  const [serverReachable, setServerReachable] = useState(true);
  const [bootstrap, setBootstrap] = useState<BootstrapStatusResponse | null>(null);
  const [showServerConfig, setShowServerConfig] = useState(false);
  const [serverUrlInput, setServerUrlInput] = useState(client.getBaseUrl());

  // MFA challenge state
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallengeResponse | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [useBackupCode, setUseBackupCode] = useState(false);

  // Forgot password recovery state
  const [mode, setMode] = useState<"signin" | "recovery_request" | "recovery_confirm">("signin");
  const [recUsername, setRecUsername] = useState("");
  const [recReason, setRecReason] = useState("");
  const [recCode, setRecCode] = useState("");
  const [recNewPassword, setRecNewPassword] = useState("");
  const [recConfirmPassword, setRecConfirmPassword] = useState("");
  const [showRecPasswords, setShowRecPasswords] = useState(false);

  const checkCentralServer = async () => {
    setCheckingServer(true);
    try {
      await client.checkHealth();
      const bs = await client.getBootstrapStatus();
      setBootstrap(bs);
      setServerReachable(true);
      setError(null);
    } catch (err) {
      setServerReachable(false);
      setError(
        err instanceof MobileApiError
          ? err.message
          : "Unable to reach the central server. Check Server URL and tap Retry."
      );
    } finally {
      setCheckingServer(false);
    }
  };

  useEffect(() => {
    void checkCentralServer();
  }, []);

  const handleSaveServerUrl = async () => {
    await client.setBaseUrl(serverUrlInput);
    setServerUrlInput(client.getBaseUrl());
    setShowServerConfig(false);
    await checkCentralServer();
  };

  const handleSignIn = async () => {
    setError(null);
    setNotice(null);
    if (!username.trim() || !password) {
      setError("Please enter your username and password.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await client.login(username.trim(), password, portal);
      if ("mfa_required" in res && res.mfa_required) {
        setMfaChallenge(res);
        setMfaCode("");
        return;
      }
      const success = res as LoginSuccessResponse;
      onAuthenticated(success.user);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to connect to central authentication server."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyMfa = async () => {
    if (!mfaChallenge) return;
    setError(null);
    if (!mfaCode.trim()) {
      setError("Please enter your authenticator or backup code.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await client.verifySuperAdminMfa(
        mfaChallenge.mfa_challenge_token,
        mfaCode.trim(),
        useBackupCode
      );
      setMfaChallenge(null);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "MFA verification failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestRecovery = async () => {
    setError(null);
    if (!recUsername.trim()) {
      setError("Please enter the Super Admin or account username.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await client.requestPasswordRecovery(recUsername.trim(), recReason.trim());
      setNotice(res.message);
      setMode("recovery_confirm");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Recovery request failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmRecovery = async () => {
    setError(null);
    const pwErr = validateStrictLowercasePassword(recNewPassword);
    if (pwErr) {
      setError(pwErr);
      return;
    }
    if (recNewPassword !== recConfirmPassword) {
      setError("New password and confirmation do not match.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await client.confirmPasswordRecovery({
        username: recUsername.trim(),
        recoveryCode: recCode.trim(),
        newPassword: recNewPassword,
        confirmPassword: recConfirmPassword,
      });
      setMode("signin");
      setUsername(recUsername.trim());
      setPassword("");
      setNotice(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Recovery confirmation failed.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <View style={styles.brandHeader}>
          <Text style={styles.brandTitle}>SELAM HOSPITAL CAFETERIA</Text>
          <Text style={styles.brandSubtitle}>
            Centralized Mobile Authentication · Web & Mobile Shared Account
          </Text>
        </View>

        {/* Central Server Status */}
        <View style={styles.card}>
          <View style={styles.serverRow}>
            <View style={styles.serverTextWrap}>
              <Text style={styles.metaLabel}>Central Authentication Server</Text>
              <Text style={styles.metaMono} numberOfLines={1}>
                {client.getBaseUrl()}
              </Text>
            </View>
            <TouchableOpacity
              onPress={() => setShowServerConfig((s) => !s)}
              style={styles.smallOutlineBtn}
            >
              <Text style={styles.smallOutlineBtnText}>
                {showServerConfig ? "Close" : "Server URL"}
              </Text>
            </TouchableOpacity>
          </View>

          {showServerConfig && (
            <View style={styles.serverConfigBox}>
              <TextInput
                value={serverUrlInput}
                onChangeText={setServerUrlInput}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="http://192.168.1.50:3000/api/v1"
                style={styles.input}
              />
              <TouchableOpacity onPress={handleSaveServerUrl} style={styles.tealBtn}>
                <Text style={styles.primaryBtnText}>Save & Test Connection</Text>
              </TouchableOpacity>
            </View>
          )}

          {checkingServer ? (
            <View style={styles.statusRow}>
              <ActivityIndicator size="small" color="#0D9488" />
              <Text style={styles.statusInfo}>Connecting to central server...</Text>
            </View>
          ) : !serverReachable ? (
            <View style={styles.offlineBanner}>
              <Text style={styles.errorText}>
                Offline or central server unreachable. Same credentials work once connected.
              </Text>
              <TouchableOpacity onPress={checkCentralServer} style={styles.retryBtn}>
                <Text style={styles.retryBtnText}>Retry Connection</Text>
              </TouchableOpacity>
            </View>
          ) : bootstrap?.setup_open ? (
            <View style={styles.warningBanner}>
              <Text style={styles.warningTitle}>Central Initial Setup Required</Text>
              <Text style={styles.warningBody}>
                No Super Admin account exists yet on the central server. Complete the one-time First Super Admin Registration on the central web workstation, then sign in here using the exact same username and password. Mobile registration is disabled for security.
              </Text>
            </View>
          ) : (
            <Text style={styles.connectedText}>
              Connected · One permanent Super Admin account active across all web & mobile devices
            </Text>
          )}
        </View>

        {notice && (
          <View style={styles.noticeBox}>
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        )}

        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {/* MFA Verification Screen */}
        {mfaChallenge ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Two-Factor Verification</Text>
            <Text style={styles.cardSubtitle}>
              Enter the 6-digit code from your authenticator app for @{mfaChallenge.username}.
            </Text>
            <TextInput
              value={mfaCode}
              onChangeText={setMfaCode}
              keyboardType={useBackupCode ? "default" : "number-pad"}
              autoCapitalize="none"
              placeholder={useBackupCode ? "ABCD-1234" : "123456"}
              style={styles.input}
            />
            <TouchableOpacity
              onPress={() => setUseBackupCode((v) => !v)}
              style={styles.linkBtn}
            >
              <Text style={styles.linkText}>
                {useBackupCode ? "Use 6-digit authenticator code instead" : "Use a single-use backup code"}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={handleVerifyMfa}
              disabled={submitting}
              style={[styles.primaryBtn, submitting && styles.disabledBtn]}
            >
              <Text style={styles.primaryBtnText}>
                {submitting ? "Verifying..." : "Verify & Sign In"}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => {
                setMfaChallenge(null);
                setError(null);
              }}
              style={styles.secondaryBtn}
            >
              <Text style={styles.secondaryBtnText}>Back to Sign In</Text>
            </TouchableOpacity>
          </View>
        ) : mode === "signin" ? (
          <View style={styles.card}>
            <View style={styles.portalTabs}>
              <TouchableOpacity
                onPress={() => setPortal("super_admin")}
                style={[styles.portalTab, portal === "super_admin" && styles.portalTabActive]}
              >
                <Text
                  style={[
                    styles.portalTabText,
                    portal === "super_admin" && styles.portalTabTextActive,
                  ]}
                >
                  Super Admin
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setPortal("staff")}
                style={[styles.portalTab, portal === "staff" && styles.portalTabActive]}
              >
                <Text
                  style={[styles.portalTabText, portal === "staff" && styles.portalTabTextActive]}
                >
                  Staff & Admin
                </Text>
              </TouchableOpacity>
            </View>

            <Text style={styles.cardTitle}>
              {portal === "super_admin" ? "Super Admin Sign In" : "Staff & Admin Sign In"}
            </Text>
            <Text style={styles.cardSubtitle}>
              Use the exact same username and password registered on the central system.
            </Text>

            <Text style={styles.fieldLabel}>Username</Text>
            <TextInput
              value={username}
              onChangeText={setUsername}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="Enter username"
              style={styles.input}
            />

            <Text style={styles.fieldLabel}>Password</Text>
            <View style={styles.passwordRow}>
              <TextInput
                value={password}
                onChangeText={setPassword}
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="Enter password"
                style={[styles.input, styles.passwordInput]}
              />
              <TouchableOpacity
                onPress={() => setShowPassword((v) => !v)}
                style={styles.showToggle}
              >
                <Text style={styles.showToggleText}>{showPassword ? "Hide" : "Show"}</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.rowBetween}>
              <Text style={styles.policyNoteText}>Unlimited validity · No auto-lock</Text>
              <TouchableOpacity
                onPress={() => {
                  setError(null);
                  setRecUsername(username.trim());
                  setMode("recovery_request");
                }}
              >
                <Text style={styles.linkText}>Forgot Password?</Text>
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              onPress={handleSignIn}
              disabled={submitting}
              style={[styles.primaryBtn, submitting && styles.disabledBtn]}
            >
              <Text style={styles.primaryBtnText}>
                {submitting ? "Signing In..." : "Sign In"}
              </Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>
              {mode === "recovery_request"
                ? "Request Account Recovery"
                : "Enter Recovery Code & New Password"}
            </Text>
            <Text style={styles.cardSubtitle}>{STRICT_PASSWORD_HINT}</Text>

            <Text style={styles.fieldLabel}>Username</Text>
            <TextInput
              value={recUsername}
              onChangeText={setRecUsername}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="Super Admin username"
              style={styles.input}
            />

            {mode === "recovery_request" ? (
              <>
                <Text style={styles.fieldLabel}>Reason (optional)</Text>
                <TextInput
                  value={recReason}
                  onChangeText={setRecReason}
                  placeholder="Lost password / phone replacement"
                  style={styles.input}
                />
                <TouchableOpacity
                  onPress={handleRequestRecovery}
                  disabled={submitting}
                  style={[styles.primaryBtn, submitting && styles.disabledBtn]}
                >
                  <Text style={styles.primaryBtnText}>
                    {submitting ? "Submitting..." : "Send Recovery Request"}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => setMode("recovery_confirm")}
                  style={styles.linkBtn}
                >
                  <Text style={styles.linkText}>Already have a recovery code?</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <Text style={styles.fieldLabel}>One-Time Recovery Code</Text>
                <TextInput
                  value={recCode}
                  onChangeText={setRecCode}
                  autoCapitalize="characters"
                  placeholder="SLM-XXXX-XXXX"
                  style={styles.input}
                />
                <Text style={styles.fieldLabel}>New Password (8–12 lowercase a–z)</Text>
                <View style={styles.passwordRow}>
                  <TextInput
                    value={recNewPassword}
                    onChangeText={setRecNewPassword}
                    secureTextEntry={!showRecPasswords}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="8–12 lowercase letters"
                    style={[styles.input, styles.passwordInput]}
                  />
                  <TouchableOpacity
                    onPress={() => setShowRecPasswords((v) => !v)}
                    style={styles.showToggle}
                  >
                    <Text style={styles.showToggleText}>{showRecPasswords ? "Hide" : "Show"}</Text>
                  </TouchableOpacity>
                </View>
                <Text style={styles.fieldLabel}>Confirm New Password</Text>
                <TextInput
                  value={recConfirmPassword}
                  onChangeText={setRecConfirmPassword}
                  secureTextEntry={!showRecPasswords}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="Re-enter new password"
                  style={styles.input}
                />
                <TouchableOpacity
                  onPress={handleConfirmRecovery}
                  disabled={submitting}
                  style={[styles.primaryBtn, submitting && styles.disabledBtn]}
                >
                  <Text style={styles.primaryBtnText}>
                    {submitting ? "Resetting..." : "Reset Password"}
                  </Text>
                </TouchableOpacity>
              </>
            )}

            <TouchableOpacity
              onPress={() => {
                setError(null);
                setMode("signin");
              }}
              style={styles.secondaryBtn}
            >
              <Text style={styles.secondaryBtnText}>Back to Sign In</Text>
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: "#F8FAFC" },
  container: { padding: 18, paddingBottom: 36 },
  brandHeader: { marginTop: 12, marginBottom: 16 },
  brandTitle: { fontSize: 20, fontWeight: "800", color: "#0F294A" },
  brandSubtitle: { fontSize: 12, color: "#475569", marginTop: 4 },
  card: {
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    padding: 16,
    marginBottom: 14,
  },
  serverRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  serverTextWrap: { flex: 1 },
  metaLabel: { fontSize: 11, fontWeight: "700", color: "#64748B", textTransform: "uppercase" },
  metaMono: { fontSize: 12, color: "#0F294A", marginTop: 2 },
  smallOutlineBtn: {
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  smallOutlineBtnText: { fontSize: 12, fontWeight: "600", color: "#0F294A" },
  serverConfigBox: { marginTop: 12, gap: 8 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10 },
  statusInfo: { fontSize: 12, color: "#475569" },
  connectedText: { fontSize: 12, color: "#15803D", fontWeight: "600", marginTop: 10 },
  offlineBanner: { marginTop: 10, gap: 8 },
  retryBtn: {
    backgroundColor: "#DC2626",
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: "center",
  },
  retryBtnText: { color: "#FFFFFF", fontWeight: "700", fontSize: 12 },
  warningBanner: {
    marginTop: 10,
    backgroundColor: "#FFFBEB",
    borderWidth: 1,
    borderColor: "#FCD34D",
    borderRadius: 10,
    padding: 12,
  },
  warningTitle: { fontSize: 13, fontWeight: "700", color: "#78350F" },
  warningBody: { fontSize: 12, color: "#92400E", marginTop: 4, lineHeight: 17 },
  noticeBox: {
    backgroundColor: "#ECFDF5",
    borderWidth: 1,
    borderColor: "#A7F3D0",
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  },
  noticeText: { color: "#065F46", fontSize: 12, fontWeight: "600" },
  errorBox: {
    backgroundColor: "#FEF2F2",
    borderWidth: 1,
    borderColor: "#FECACA",
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  },
  errorText: { color: "#B91C1C", fontSize: 12, fontWeight: "600" },
  portalTabs: {
    flexDirection: "row",
    backgroundColor: "#F1F5F9",
    borderRadius: 10,
    padding: 4,
    marginBottom: 14,
  },
  portalTab: { flex: 1, paddingVertical: 8, alignItems: "center", borderRadius: 8 },
  portalTabActive: { backgroundColor: "#0F294A" },
  portalTabText: { fontSize: 13, fontWeight: "600", color: "#475569" },
  portalTabTextActive: { color: "#FFFFFF" },
  cardTitle: { fontSize: 17, fontWeight: "700", color: "#0F172A" },
  cardSubtitle: { fontSize: 12, color: "#64748B", marginTop: 4, marginBottom: 12 },
  fieldLabel: { fontSize: 12, fontWeight: "600", color: "#334155", marginTop: 10, marginBottom: 4 },
  input: {
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: "#0F172A",
    backgroundColor: "#FFFFFF",
  },
  passwordRow: { flexDirection: "row", alignItems: "center" },
  passwordInput: { flex: 1 },
  showToggle: {
    marginLeft: 8,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 10,
  },
  showToggleText: { fontSize: 12, fontWeight: "700", color: "#0F294A" },
  rowBetween: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 12,
    marginBottom: 14,
    gap: 8,
  },
  policyNoteText: { fontSize: 11, color: "#64748B" },
  linkBtn: { marginTop: 10, alignItems: "center" },
  linkText: { fontSize: 12, fontWeight: "700", color: "#0D9488" },
  primaryBtn: {
    backgroundColor: "#0F294A",
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: "center",
    marginTop: 8,
  },
  tealBtn: {
    backgroundColor: "#0D9488",
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: "center",
  },
  disabledBtn: { opacity: 0.55 },
  primaryBtnText: { color: "#FFFFFF", fontSize: 14, fontWeight: "700" },
  secondaryBtn: {
    backgroundColor: "#F1F5F9",
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: "center",
    marginTop: 10,
  },
  secondaryBtnText: { color: "#334155", fontSize: 13, fontWeight: "600" },
});
