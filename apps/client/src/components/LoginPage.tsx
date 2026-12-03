import { useState } from 'react';
import { Eye, EyeOff, AlertCircle, ArrowRight, Check, Lock } from 'lucide-react';
import * as api from '../api';

interface LoginPageProps {
  onLogin: () => void;
  lockedReason?: 'sleep' | null;
  onVaultReset?: () => void;
}

export function LoginPage({ onLogin, lockedReason = null, onVaultReset }: LoginPageProps) {
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showForgot, setShowForgot] = useState(false);
  const [resetConfirm, setResetConfirm] = useState('');
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const isDesktop = Boolean(window.s3FinderDesktop?.isDesktop);

  const canConfirmReset = resetConfirm.trim().toUpperCase() === 'RESET';

  const handleResetVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canConfirmReset || resetting) return;
    setResetError(null);
    setResetting(true);
    try {
      await api.resetVault();
      onVaultReset?.();
    } catch (err: any) {
      setResetError(err.message || 'Failed to reset vault');
    } finally {
      setResetting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      await api.login(password, rememberMe);
      onLogin();
    } catch (err: any) {
      setError(err.message || 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        {/* Header */}
        <div className="text-center mb-6 sm:mb-8">
          <div className="flex items-center justify-center mx-auto mb-4 sm:mb-5">
            <img
              src="/s3Finder.png"
              alt="S3 Finder"
              className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl object-cover"
            />
          </div>
          <h1 className="text-lg sm:text-xl font-semibold text-foreground">
            {showForgot ? 'Forgot Password' : 'Welcome back'}
          </h1>
          <p className="text-sm text-foreground-muted mt-1.5 sm:mt-2">
            {showForgot ? 'How to reset your password' : 'Enter your password to continue'}
          </p>
        </div>

        {/* Card */}
        <div className="bg-background-secondary border border-border rounded-lg p-4 sm:p-5">
          {!showForgot && lockedReason === 'sleep' && (
            <div className="mb-3 p-3 rounded-md bg-accent-purple/10 border border-accent-purple/25 text-foreground text-xs flex items-center gap-2">
              <Lock className="w-4 h-4 text-accent-purple flex-shrink-0" aria-hidden="true" />
              <span>Locked automatically after sleep — enter your password to unlock.</span>
            </div>
          )}
          {showForgot ? (
            <div className="space-y-4">
              {isDesktop ? (
                <form onSubmit={handleResetVault} className="space-y-3">
                  <div className="p-3 rounded-md bg-accent-red/10 border border-accent-red/25 text-xs text-foreground-secondary space-y-1.5 leading-relaxed">
                    <p className="font-medium text-accent-red flex items-center gap-1.5">
                      <AlertCircle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
                      Reset Local Vault &amp; Delete All Data
                    </p>
                    <p>
                      Saved S3 credentials are encrypted with your master password and cannot be recovered. Resetting will permanently delete your password, all saved S3 connections, and all local database data, then return you to initial password setup.
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="reset-confirm" className="text-xs text-foreground-secondary block">
                      Type <code className="bg-background-tertiary px-1.5 py-0.5 rounded font-mono text-foreground">RESET</code> to confirm
                    </label>
                    <input
                      id="reset-confirm"
                      type="text"
                      value={resetConfirm}
                      onChange={(e) => setResetConfirm(e.target.value)}
                      className="input h-10 text-sm font-mono"
                      placeholder="Type RESET to confirm"
                      autoComplete="off"
                      disabled={resetting}
                    />
                  </div>

                  {resetError && (
                    <div className="p-3 rounded-md bg-accent-red/10 border border-accent-red/20 text-accent-red text-sm flex items-center gap-2" role="alert">
                      <AlertCircle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
                      {resetError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={!canConfirmReset || resetting}
                    className="w-full py-2.5 px-4 rounded-md bg-accent-red text-white hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed transition-all text-sm font-medium"
                  >
                    {resetting ? 'Deleting local data...' : 'Delete All Data & Reset'}
                  </button>
                </form>
              ) : (
                <p className="text-sm text-foreground-secondary leading-relaxed">
                  Your password was set via the <code className="text-xs bg-background-tertiary px-1.5 py-0.5 rounded font-mono">APP_PASSWORD</code> environment variable or the setup wizard. To reset it, set <code className="text-xs bg-background-tertiary px-1.5 py-0.5 rounded font-mono">APP_PASSWORD</code> and restart the server.
                </p>
              )}
              <button
                type="button"
                onClick={() => {
                  setShowForgot(false);
                  setResetConfirm('');
                  setResetError(null);
                }}
                disabled={resetting}
                className={
                  isDesktop
                    ? 'w-full py-2.5 px-4 rounded-md border border-border bg-background-tertiary/60 text-foreground-secondary hover:text-foreground hover:border-border-hover disabled:opacity-50 transition-all text-sm font-medium'
                    : 'w-full py-3 px-4 rounded-md bg-accent-purple text-white hover:brightness-110 transition-all text-sm font-medium'
                }
              >
                Back to login
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-3">
              <div className="space-y-1.5">
                <label htmlFor="password" className="text-sm text-foreground-secondary">Password</label>
                <div className="relative">
                  <input
                    id="password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="input pr-10 font-mono h-10 text-sm"
                    placeholder="Enter password"
                    required
                    autoFocus
                    autoComplete="current-password"
                    aria-describedby={error ? 'login-error' : undefined}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute inset-y-0 right-0 px-3 flex items-center text-foreground-muted hover:text-foreground transition-colors"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
                  </button>
                </div>
              </div>

              {!isDesktop && (
                <label className="flex items-center gap-3 cursor-pointer group py-1">
                  <span
                    className={`w-5 h-5 rounded-full border flex items-center justify-center transition-all ${rememberMe
                        ? 'bg-accent-purple border-accent-purple'
                        : 'border-border bg-transparent group-hover:border-border-hover'
                      }`}
                    aria-hidden="true"
                  >
                    {rememberMe && <Check className="w-3 h-3 text-white" aria-hidden="true" />}
                  </span>
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="sr-only"
                    aria-label="Remember me for 7 days"
                  />
                  <span className="text-sm text-foreground-secondary group-hover:text-foreground transition-colors">Remember me</span>
                </label>
              )}

              {error && (
                <div id="login-error" className="p-3 rounded-md bg-accent-red/10 border border-accent-red/20 text-accent-red text-sm flex items-center gap-2" role="alert">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={loading || !password}
                className="w-full py-3 px-4 rounded-md bg-accent-purple text-white hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed transition-all text-sm font-medium flex items-center justify-center gap-2"
              >
                {loading ? (
                  <span className="flex items-center gap-2">
                    <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                    </svg>
                    Signing in...
                  </span>
                ) : (
                  <span className="flex items-center gap-2">
                    Continue
                    <ArrowRight className="w-4 h-4" />
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setShowForgot(true)}
                className="w-full text-sm text-foreground-muted hover:text-foreground transition-colors py-1"
              >
                Forgot password?
              </button>
            </form>
          )}
        </div>

      </div>
    </div>
  );
}
