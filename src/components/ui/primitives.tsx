'use client';

import React from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

const BASE_BUTTON =
  'inline-flex items-center justify-center gap-2 rounded-[var(--dm-radius-control)] font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed';

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[var(--dm-btn-primary-bg)] hover:bg-[var(--dm-btn-primary-hover)] text-[var(--dm-btn-primary-text)] border border-transparent',
  secondary:
    'border border-[var(--dm-border-strong)] bg-[var(--dm-bg-surface)] hover:bg-[var(--dm-bg-elevated)] text-zinc-800 dark:text-zinc-100',
  ghost:
    'border border-[var(--dm-border)] bg-transparent hover:bg-[var(--dm-bg-elevated)] text-zinc-700 dark:text-zinc-200',
  danger:
    'border border-red-600/30 bg-red-500/10 hover:bg-red-500/20 text-red-700 dark:text-red-300',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'min-h-[44px] sm:min-h-[34px] px-3 py-1.5 text-xs',
  md: 'min-h-[44px] sm:min-h-[36px] px-3.5 py-2 text-xs sm:text-[13px]',
};

export function buttonClasses(
  variant: ButtonVariant = 'secondary',
  size: ButtonSize = 'md',
  extra = '',
): string {
  return `${BASE_BUTTON} ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${extra}`.trim();
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className = '',
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={buttonClasses(variant, size, className)}
      {...props}
    />
  );
}

export const INPUT_CONTROL_CLASS =
  'w-full min-h-[44px] sm:min-h-[36px] rounded-[var(--dm-radius-control)] bg-[var(--dm-input-bg)] border border-[var(--dm-border)] px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500';

export const SELECT_CONTROL_CLASS =
  'min-h-[44px] sm:min-h-[36px] rounded-[var(--dm-radius-control)] bg-[var(--dm-input-bg)] border border-[var(--dm-border)] px-2.5 py-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-100';

export const SURFACE_CARD_CLASS =
  'rounded-[var(--dm-radius-surface)] border border-[var(--dm-border)] bg-[var(--dm-bg-surface)]';
