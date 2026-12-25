import type { ReactNode } from 'react';

export interface EmptyStateAction {
  label: string;
  onClick: () => void;
  primary?: boolean;
}

export interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  description: string;
  actions?: EmptyStateAction[];
  compact?: boolean;
}

export function EmptyState({ icon, title, description, actions, compact = false }: EmptyStateProps) {
  return (
    <div className={`${compact ? 'py-10' : 'py-20'} px-4 flex flex-col items-center justify-center text-center`}>
      <div
        className={`${compact ? 'w-10 h-10 rounded-xl mb-3' : 'w-12 h-12 rounded-2xl mb-4'} flex items-center justify-center`}
        style={{ background: 'var(--chip-bg)', color: 'var(--text-muted)' }}
      >
        {icon}
      </div>
      <div className={`${compact ? 'text-[14px]' : 'text-[15px]'} font-medium mb-1`} style={{ color: 'var(--text-primary)' }}>
        {title}
      </div>
      <p className={`${compact ? 'text-[12.5px] mb-4' : 'text-[13px] mb-5'} max-w-sm leading-relaxed`} style={{ color: 'var(--text-secondary)' }}>
        {description}
      </p>
      {actions && actions.length > 0 && (
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          {actions.map((act) => (
            <button
              key={act.label}
              type="button"
              onClick={act.onClick}
              className={`frosted-btn ${act.primary ? 'primary' : ''} ${
                compact ? 'px-4 py-1.5 text-[12.5px]' : 'px-5 py-2 text-[13px]'
              } rounded-full font-medium`}
            >
              {act.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
