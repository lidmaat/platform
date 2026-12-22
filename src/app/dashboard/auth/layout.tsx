import { LidmaatLogo } from "@/components/brand/brand";
import { LocaleSwitcher } from "@/components/common/locale-switcher";

// The pages before signing in: login, forgotten password, password reset, invites. No sidebar.
export default function AuthLayout({ children }: LayoutProps<"/dashboard/auth">) {
  return (
    <main className="flex min-h-svh items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-3">
        <div className="flex justify-center pb-3">
          <LidmaatLogo size="lg" />
        </div>
        {children}
        <div className="flex justify-end">
          <LocaleSwitcher />
        </div>
      </div>
    </main>
  );
}
