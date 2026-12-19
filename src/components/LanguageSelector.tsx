import { Languages } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { LANGUAGE_LABELS } from '../i18n/translations';
import { LanguageCode } from '../types';

export function LanguageSelector({
  dark = false,
  compact = false,
}: {
  dark?: boolean;
  compact?: boolean;
}) {
  const { language, setLanguage, t } = useAuth();

  return (
    <div className="inline-flex items-center gap-1.5">
      {!compact && (
        <Languages className={`w-4 h-4 shrink-0 ${dark ? 'text-slate-300' : 'text-slate-500'}`} />
      )}
      <label className="sr-only" htmlFor="fintrust-lang-select">
        {t('lang.label')}
      </label>
      <select
        id="fintrust-lang-select"
        aria-label={t('lang.label')}
        value={language}
        onChange={(e) => void setLanguage(e.target.value as LanguageCode)}
        className={`text-xs font-semibold rounded-lg border px-2.5 py-1.5 cursor-pointer transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 ${
          dark
            ? 'bg-slate-800/90 border-slate-700 text-slate-100 hover:bg-slate-800'
            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
        }`}
      >
        {(Object.keys(LANGUAGE_LABELS) as LanguageCode[]).map((code) => (
          <option key={code} value={code} className="bg-white text-slate-900">
            {LANGUAGE_LABELS[code].native} ({LANGUAGE_LABELS[code].short})
          </option>
        ))}
      </select>
    </div>
  );
}
