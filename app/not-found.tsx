import Link from "next/link";
import { Home } from "lucide-react";

export default function NotFoundPage() {
  return (
    <main className="route-state">
      <h1>这里没有家庭记录</h1>
      <p>地址可能已经变化，回到首页继续查找物品。</p>
      <Link className="primary-action" href="/"><Home size={17} /> 返回首页</Link>
    </main>
  );
}
