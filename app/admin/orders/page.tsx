import Link from "next/link";
import { notFound } from "next/navigation";
import OrderShipmentForm from "@/components/admin/OrderShipmentForm";
import { listAdminOrders } from "@/lib/server/adminOrders";
import { referralUser } from "@/lib/server/referralAuth";

const linkClass = "font-medium underline underline-offset-4";
const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

/** Shows paginated order and payment statuses with shipment actions for verified order admins. */
export default async function AdminOrdersPage({ searchParams }: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const user = await referralUser();
  if (!user?.canManageOrders) notFound();
  const rawPage = (await searchParams).page;
  const parsedPage = typeof rawPage === "string" ? Number(rawPage) : 1;
  const page = Number.isSafeInteger(parsedPage) && parsedPage > 0 && parsedPage <= 100000 ? parsedPage : 1;
  const { orders, hasMore } = await listAdminOrders(page);

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-3xl font-semibold tracking-tight">Orders</h1>
        {user.isAdmin ? <Link href="/admin/referrals" className={linkClass}>Manage referrals</Link> : null}
      </div>
      {orders.length === 0 ? (
        <p className="mt-6 text-sm text-zinc-600">{page === 1 ? "No orders yet." : "No orders on this page."}</p>
      ) : (
        <div role="region" aria-label="Store orders" tabIndex={0} className="mt-6 overflow-x-auto rounded-xl border border-zinc-200">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-zinc-50 text-zinc-700">
              <tr>
                <th scope="col" className="px-4 py-3">Order</th>
                <th scope="col" className="px-4 py-3">Customer</th>
                <th scope="col" className="px-4 py-3">Total</th>
                <th scope="col" className="px-4 py-3">Payment</th>
                <th scope="col" className="px-4 py-3">Shipment</th>
                <th scope="col" className="px-4 py-3">Tracking and email</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 border-t border-zinc-200">
              {orders.map(order => {
                const canShip = order.paymentStatus === "paid" && order.shipmentStatus === "unshipped";
                const canRetry = order.paymentStatus === "paid" && order.shipmentStatus === "shipped"
                  && Boolean(order.email && order.trackingNumber && !order.shipmentEmailSentAt);
                return (
                  <tr key={order.id} className="align-top">
                    <th scope="row" className="px-4 py-4 font-medium">
                      <div>#{order.id}</div>
                      {order.invoiceNumber ? <div className="mt-1 text-xs text-zinc-600">{order.invoiceNumber}</div> : null}
                      <time dateTime={order.createdAt.toISOString()} className="mt-1 block whitespace-nowrap text-xs text-zinc-600">
                        {dateFormat.format(order.createdAt)} UTC
                      </time>
                    </th>
                    <td className="px-4 py-4 wrap-anywhere">{order.email ?? "Unavailable"}</td>
                    <td className="whitespace-nowrap px-4 py-4">
                      {new Intl.NumberFormat("en-US", { style: "currency", currency: order.currency.trim() }).format(Number(order.total))}
                    </td>
                    <td className="px-4 py-4 capitalize">{order.paymentStatus}</td>
                    <td className="px-4 py-4 capitalize">{order.shipmentStatus}</td>
                    <td className="px-4 py-4">
                      {order.trackingNumber ? (
                        <div className="mb-2 wrap-anywhere">
                          <p>{order.shippingCarrier} · {order.trackingNumber}</p>
                          <p className="mt-1 text-xs text-zinc-600">
                            {order.shipmentEmailSentAt ? "Email sent" : order.email ? "Email pending" : "Customer email unavailable"}
                          </p>
                        </div>
                      ) : null}
                      {canShip || canRetry ? <OrderShipmentForm orderId={order.id} canShip={canShip} canRetry={canRetry} /> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {page > 1 || hasMore ? (
        <nav aria-label="Order pages" className="mt-5 flex items-center gap-4 text-sm">
          {page > 1 ? <Link href={`/admin/orders?page=${page - 1}`} className={linkClass}>Previous</Link> : null}
          <span>Page {page}</span>
          {hasMore ? <Link href={`/admin/orders?page=${page + 1}`} className={linkClass}>Next</Link> : null}
        </nav>
      ) : null}
    </main>
  );
}
