"use client";

import { AlertTriangle, Home, RotateCcw } from "lucide-react";
import { useEffect } from "react";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("页面加载失败", error.digest ?? error.name);
  }, [error]);

  return (
    <main className="route-state">
      <AlertTriangle size={28} />
      <h1>页面暂时没有准备好</h1>
      <p>家庭数据没有丢失。请重新加载；如果问题持续出现，可查看服务健康状态。</p>
      <div className="route-state-actions">
        <button type="button" className="ghost-button" onClick={() => { window.location.href = "/"; }}><Home size={17} /> 返回首页</button>
        <button type="button" className="primary-action" onClick={reset}><RotateCcw size={17} /> 重新加载</button>
      </div>
    </main>
  );
}
