import { redirect } from "next/navigation";
import AdminLayBackProducts from "@/app/admin/AdminLayBackProducts";
import { requireMaster } from "@/lib/auth/require-master";

export const dynamic = "force-dynamic";

export default async function AdminLayBackPage() {
  const gate = await requireMaster();
  if (!gate.ok) {
    if (gate.res.status === 401) redirect("/login?next=%2Fadmin%2Flayback");
    redirect("/app");
  }

  return (
    <main className="admin-content">
      <AdminLayBackProducts />
    </main>
  );
}
