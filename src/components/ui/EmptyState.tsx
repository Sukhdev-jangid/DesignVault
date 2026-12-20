import React from 'react';

interface EmptyStateProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  action,
}) => {
  return (
    <div className="bg-surface-panel border border-dashed border-line-strong rounded-xl py-14 px-6 flex flex-col items-center justify-center text-center max-w-xl mx-auto">
      <div className="w-12 h-12 rounded-xl bg-surface-subtle text-ink-secondary flex items-center justify-center mb-4">
        {icon}
      </div>
      <h3 className="text-base font-semibold text-ink-primary">{title}</h3>
      <p className="text-sm text-ink-secondary mt-1.5 max-w-md">{description}</p>
      {action ? <div className="mt-5 flex items-center gap-2.5">{action}</div> : null}
    </div>
  );
};
