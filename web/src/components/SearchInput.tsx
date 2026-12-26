interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
}

export function SearchInput({
  value,
  onChange,
  placeholder = '搜索...',
  className = 'w-60',
}: SearchInputProps) {
  return (
    <div className={`inline-search-box ${className}`}>
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
        style={{ color: 'var(--text-muted)' }}
        className="shrink-0"
      >
        <circle cx="11" cy="11" r="7.5" />
        <path d="M20 20l-3.5-3.5" />
      </svg>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full bg-transparent outline-none text-[13px]"
        style={{ color: 'var(--text-primary)' }}
      />
      {value && (
        <button
          type="button"
          title="清空"
          aria-label="清空"
          onClick={() => onChange('')}
          className="w-5 h-5 rounded-full flex items-center justify-center hover:bg-[var(--win-btn-hover)] shrink-0 cursor-pointer transition-colors"
          style={{ color: 'var(--text-secondary)' }}
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      )}
    </div>
  );
}
