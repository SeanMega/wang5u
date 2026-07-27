import { LoaderCircle } from "lucide-react";

export default function LoadingPage() {
  return <main className="route-state"><LoaderCircle className="spin" size={28} /><p>正在读取家庭状态…</p></main>;
}
