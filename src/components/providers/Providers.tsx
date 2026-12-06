'use client';

import { ThemeProvider } from './ThemeProvider';
import { I18nProvider } from '@/i18n/I18nProvider';
import { Toaster } from '@/components/ui/Toaster';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider>
      <I18nProvider>
        {children}
        <Toaster />
      </I18nProvider>
    </ThemeProvider>
  );
}
