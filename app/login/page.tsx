import type { Metadata } from "next";
import Image from "next/image";
import { redirect } from "next/navigation";
import { isAccessProtectionEnabled } from "@/lib/security";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "家庭访问验证｜忘无忧",
  robots: { index: false, follow: false },
};

type LoginPageProps = {
  searchParams: Promise<{ error?: string | string[] }>;
};

export default async function LoginPage({ searchParams }: LoginPageProps) {
  if (!isAccessProtectionEnabled()) redirect("/");
  const parameters = await searchParams;
  const hasError = parameters.error === "1" || (Array.isArray(parameters.error) && parameters.error.includes("1"));

  return (
    <main className="login-page">
      <section className="login-card" aria-labelledby="login-title">
        <div className="login-brand" aria-hidden="true">
          <Image className="brand-logo-image" src="/icons/logo-mark-128.png" alt="" width={128} height={128} priority />
        </div>
        <p className="login-eyebrow">家庭资源数字孪生</p>
        <h1 id="login-title">进入忘无忧</h1>
        <p className="login-intro">这是你家的私有服务。请输入管理员配置的家庭访问口令。</p>

        <form className="login-form" action="/api/auth/login" method="post">
          <label htmlFor="accessToken">家庭访问口令</label>
          <input
            id="accessToken"
            name="accessToken"
            type="password"
            autoComplete="current-password"
            autoCapitalize="none"
            autoCorrect="off"
            maxLength={512}
            required
            autoFocus
          />
          {hasError ? <p className="login-error" role="alert">访问口令不正确，请重新输入。</p> : null}
          <button type="submit">安全进入</button>
        </form>

        <p className="login-note">口令仅发送给这台家庭服务器，不会写入网址或浏览器存储。</p>
      </section>
    </main>
  );
}
