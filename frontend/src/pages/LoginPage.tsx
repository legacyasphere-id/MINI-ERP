import { useState } from 'react';
import { APP_NAME } from '@/lib/constants';
import { useLogin, useDemoLogin } from '@/hooks/useAuth';
import {
  classifyLoginError,
  DEMO_ADMIN_EMAIL,
  DEMO_ADMIN_PASSWORD,
  isEnvDemoMode,
} from '@/services/demoAdapter';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function LoginPage() {
  const login = useLogin();
  const demoLogin = useDemoLogin();
  const [email,    setEmail]    = useState('');
  const [password, setPassword] = useState('');

  const isBusy = login.isPending || demoLogin.isPending;
  const errorKind = login.isError ? classifyLoginError(login.error) : null;
  const envDemo = isEnvDemoMode();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password || isBusy) return;
    login.mutate({ email, password });
  };

  const handleFillDemo = () => {
    setEmail(DEMO_ADMIN_EMAIL);
    setPassword(DEMO_ADMIN_PASSWORD);
  };

  return (
    <div className="flex h-screen items-center justify-center bg-surface-base">
      <div className="w-full max-w-sm px-6">
        {/* Logo / wordmark */}
        <div className="mb-8 text-center">
          <p className="label-caps text-ink-muted mb-1">Welcome to</p>
          <h1 className="font-heading text-3xl font-bold text-ink">{APP_NAME}</h1>
          {envDemo && (
            <div className="mt-3 inline-flex items-center gap-1.5 rounded border border-accent-gold/40 bg-accent-gold/10 px-2.5 py-1 text-xs font-medium text-accent-gold">
              <span className="h-1.5 w-1.5 rounded-full bg-accent-gold" aria-hidden />
              Demo Mode (Offline Seed)
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <label className="label-caps text-ink-muted" htmlFor="email">Email</label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@inventoryos.com"
              disabled={isBusy}
              required
              className="bg-surface-card"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="label-caps text-ink-muted" htmlFor="password">Password</label>
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="********"
              disabled={isBusy}
              required
              className="bg-surface-card"
            />
          </div>

          {errorKind === 'invalid_credentials' && (
            <p role="alert" className="text-sm text-status-error text-center">
              Invalid email or password.
            </p>
          )}

          {errorKind === 'service_unavailable' && (
            <div
              role="alert"
              className="rounded border border-status-warning/40 bg-status-warning/10 p-3 text-xs text-ink"
            >
              <p className="font-medium text-status-warning">
                Database temporarily unavailable
              </p>
              <p className="mt-1 text-ink-dim leading-relaxed">
                The live database is currently offline or paused. You can retry shortly or explore the full interactive Demo Sandbox.
              </p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={isBusy}
                onClick={() => demoLogin.mutate()}
                className="mt-2.5 w-full border-accent-gold/40 text-accent-gold hover:bg-accent-gold/10"
              >
                {demoLogin.isPending ? 'Launching Demo Sandbox...' : 'Launch Demo Sandbox'}
              </Button>
            </div>
          )}

          {errorKind === 'other' && (
            <p role="alert" className="text-sm text-status-error text-center">
              Unable to sign in right now. Please check your input and try again.
            </p>
          )}

          <Button
            type="submit"
            disabled={isBusy || !email || !password}
            className="mt-1 w-full"
          >
            {login.isPending ? 'Signing in...' : 'Sign in'}
          </Button>
        </form>

        {/* Demo hint + quick fill / sandbox trigger */}
        <div className="mt-6 flex flex-col items-center gap-2 text-center text-xs text-ink-muted">
          <p>
            Demo:{' '}
            <button
              type="button"
              onClick={handleFillDemo}
              className="font-mono text-ink-dim hover:text-ink underline decoration-stroke underline-offset-2 transition-colors duration-fast"
              title="Click to autofill demo credentials"
            >
              {DEMO_ADMIN_EMAIL} / {DEMO_ADMIN_PASSWORD}
            </button>
          </p>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => demoLogin.mutate()}
            className="text-xs text-accent-blue hover:underline transition-colors duration-fast disabled:opacity-40"
          >
            {demoLogin.isPending ? 'Opening sandbox...' : 'Or explore Interactive Demo Sandbox'}
          </button>
        </div>
      </div>
    </div>
  );
}
