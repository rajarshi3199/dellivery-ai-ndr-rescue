import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  Clock3,
  FlaskConical,
  LayoutDashboard,
  Menu,
  MessageSquareText,
  PackageSearch,
  PhoneCall,
  RotateCcw,
  Settings2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import OperatorAuthModal from '../components/OperatorAuthModal.jsx';

const NAV_ITEMS = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/shipments', label: 'Shipments / NDR', icon: PackageSearch },
  { to: '/conversations', label: 'Conversations', icon: MessageSquareText },
  { to: '/voice-calls', label: 'Voice Calls', icon: PhoneCall },
  { to: '/timeline', label: 'Shipment Timeline', icon: Clock3 },
  { to: '/brands', label: 'Brand Configuration', icon: Settings2 },
  { to: '/analytics', label: 'Evaluation & Analytics', icon: BarChart3 },
];

const PAGE_TITLES = {
  '/': 'Operations Overview',
  '/shipments': 'Shipments & NDR Queue',
  '/conversations': 'Conversation Monitoring',
  '/voice-calls': 'Voice Calls (Mock)',
  '/timeline': 'Shipment Timeline',
  '/brands': 'Brand Configuration',
  '/analytics': 'Evaluation & Analytics',
};

export default function MainLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { session, isDemoMode, authVersion, resettingDemo, resetDemo, setAuthModalOpen } = useAuth();
  const location = useLocation();

  const title =
    PAGE_TITLES[location.pathname] ||
    (location.pathname.startsWith('/shipments/')
      ? 'Shipment Details'
      : location.pathname.startsWith('/conversations/')
        ? 'Conversation Thread'
        : 'Operations Console');

  const navContent = (
    <div className="flex h-full flex-col bg-slate-900 text-slate-200">
      <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-500 text-slate-950 font-bold text-sm">
            D
          </div>
          <div className="leading-tight">
            <p className="text-sm font-semibold text-white">Dellivery AI</p>
            <p className="text-[11px] text-teal-400">NDR Rescue Console</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setSidebarOpen(false)}
          className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 lg:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 space-y-1 px-3 py-4">
        {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            onClick={() => setSidebarOpen(false)}
            className={({ isActive }) =>
              `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                isActive
                  ? 'border-l-2 border-teal-400 bg-teal-500/15 text-teal-300'
                  : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
              }`
            }
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>

      <div className="border-t border-slate-800 p-4">
        <div className="rounded-lg bg-slate-800/70 p-3 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-teal-300">
            {isDemoMode ? <FlaskConical className="h-3.5 w-3.5" /> : <Activity className="h-3.5 w-3.5" />}
            {isDemoMode ? 'Synthetic Demo Sandbox' : 'Live MongoDB Data'}
          </div>
          <p className="mt-1 text-[11px] text-slate-400">
            {isDemoMode
              ? 'Zero prod writes · Mock TMS/AI/Voice'
              : 'IST display · UTC storage · PII masked'}
          </p>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Desktop persistent left sidebar */}
      <aside className="hidden w-64 shrink-0 lg:block lg:sticky lg:top-0 lg:h-screen">
        {navContent}
      </aside>

      {/* Mobile slide-over sidebar */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/50"
            onClick={() => setSidebarOpen(false)}
          />
          <aside className="relative z-50 h-full w-64 shadow-xl">{navContent}</aside>
        </div>
      )}

      {/* Main area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-slate-200 bg-white px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h1 className="truncate text-lg font-semibold text-slate-900">{title}</h1>
          </div>

          <div className="flex items-center gap-2">
            {isDemoMode && (
              <button
                type="button"
                disabled={resettingDemo}
                onClick={resetDemo}
                title="Reset synthetic demo sandbox to initial seeded state"
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-medium text-indigo-800 transition hover:bg-indigo-100 disabled:opacity-50"
              >
                <RotateCcw className={`h-3.5 w-3.5 ${resettingDemo ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">{resettingDemo ? 'Resetting...' : 'Reset Demo'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                isDemoMode
                  ? 'border-indigo-300 bg-indigo-600 text-white hover:bg-indigo-700'
                  : session.isEvaluator
                    ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
              }`}
            >
              {isDemoMode ? (
                <FlaskConical className="h-3.5 w-3.5 text-indigo-100" />
              ) : (
                <ShieldCheck className={`h-3.5 w-3.5 ${session.isEvaluator ? 'text-amber-700' : 'text-teal-600'}`} />
              )}
              <span className="hidden sm:inline">
                {isDemoMode ? 'HACKATHON DEMO' : session.operatorId}
              </span>
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${
                  isDemoMode
                    ? 'bg-white/20 text-white'
                    : session.isEvaluator
                      ? 'bg-amber-200/80 text-amber-900'
                      : 'bg-slate-200/80 text-slate-700'
                }`}
              >
                {isDemoMode
                  ? 'Sign In (Live)'
                  : session.isEvaluator
                    ? 'Evaluator · Read-Only'
                    : session.role}
              </span>
            </button>
          </div>
        </header>

        {isDemoMode && (
          <div className="border-b border-indigo-200 bg-indigo-50 px-4 py-2 text-center text-xs font-medium text-indigo-950">
            <strong>HACKATHON DEMO MODE</strong> — Interactive sandbox using 100% synthetic shipments, mock TMS, mock multilingual AI agent, and simulated voice calls. No API key required and zero production data or real customer PII are accessed.
          </div>
        )}

        {!isDemoMode && session.isEvaluator && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs font-medium text-amber-900">
            Read-only Evaluator Mode — You can inspect all 7 dashboard tabs. Write actions, edits, syncs, and voice simulations are blocked by the server (HTTP 403), and PII remains masked.
          </div>
        )}

        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6">
          <Outlet key={authVersion} />
        </main>
      </div>

      <OperatorAuthModal />
    </div>
  );
}
