import { Link } from 'react-router-dom';

function NotFoundPage() {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/60 p-12 text-center">
      <h1 className="text-3xl font-bold text-white">404</h1>
      <p className="mt-2 text-sm text-slate-400">The requested page does not exist.</p>
      <Link
        to="/"
        className="mt-6 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-medium text-slate-950 transition hover:bg-emerald-400"
      >
        Return to Operations Console
      </Link>
    </div>
  );
}

export default NotFoundPage;
