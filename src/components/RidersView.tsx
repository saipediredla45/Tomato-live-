import type { RiderRow } from '../types';

interface RidersViewProps {
  loading: boolean;
  riders: RiderRow[];
  error: string | null;
}

export function RidersView({ loading, riders, error }: RidersViewProps) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Active Couriers</h1>
        <p className="mt-1 text-sm text-zinc-600">
          Live availability and active order capacity across our delivery fleet.
        </p>
      </div>

      {error && (
        <p className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {error}
        </p>
      )}

      <section className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[600px] border-collapse text-left">
            <thead>
              <tr className="border-b border-zinc-200 bg-zinc-50 text-xs font-medium text-zinc-600">
                <th scope="col" className="px-5 py-3">Courier</th>
                <th scope="col" className="px-5 py-3">Vehicle</th>
                <th scope="col" className="px-5 py-3">Availability</th>
                <th scope="col" className="px-5 py-3 text-right">Active Capacity</th>
                <th scope="col" className="px-5 py-3 text-right">Last Ping</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 text-sm">
              {loading
                ? Array.from({ length: 2 }).map((_, i) => (
                    <tr key={i} className="h-[52px]">
                      <td colSpan={5} className="px-5 py-3">
                        <div className="h-4 w-full animate-pulse rounded bg-zinc-100" />
                      </td>
                    </tr>
                  ))
                : riders.map((rider) => (
                    <tr key={rider.id} className="hover:bg-zinc-50/70">
                      <td className="px-5 py-3.5 font-medium text-zinc-900">{rider.fullName}</td>
                      <td className="px-5 py-3.5 text-xs capitalize text-zinc-600">
                        {rider.vehicleType}
                      </td>
                      <td className="px-5 py-3.5 text-xs font-medium">
                        <span
                          className={
                            rider.availabilityStatus === 'available'
                              ? 'text-green-700'
                              : rider.availabilityStatus === 'busy'
                                ? 'text-amber-700'
                                : 'text-zinc-500'
                          }
                        >
                          {rider.availabilityStatus.charAt(0).toUpperCase() +
                            rider.availabilityStatus.slice(1)}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono text-xs tabular-nums text-zinc-800">
                        {rider.currentActiveOrders} / {rider.maxActiveOrders}
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono text-xs tabular-nums text-zinc-500">
                        {rider.lastLocationAt
                          ? new Date(rider.lastLocationAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : '—'}
                      </td>
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
