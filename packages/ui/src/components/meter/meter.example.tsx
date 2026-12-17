import { Meter } from "@/components/meter/meter";

/** The smallest useful Meter: a labelled gauge at 40 %. */
export function MeterMinimal() {
  return <Meter value={40} label="Disk used" className="max-w-panel-sm" />;
}

/** The data grid's memory budget: each intent as the budget fills, a custom range and spoken text, a small track and a long label that truncates. */
export function MeterRealistic() {
  return (
    <div className="flex max-w-panel-md flex-col gap-stack-md">
      <Meter value={32} label="Memory budget" showValue intent="success" />
      <Meter value={74} label="Memory budget" showValue intent="warning" />
      <Meter value={96} label="Memory budget" showValue intent="danger" />
      <Meter
        value={412}
        max={512}
        label="Result cache"
        showValue
        format={{ style: "unit", unit: "megabyte" }}
        getAriaValueText={(formatted) => `${formatted} of 512 MB`}
      />
      <Meter value={55} label="Quota" showValue size="small" />
      <Meter value={55} label="analytics_warehouse_replica.customer_lifetime_value_by_region_and_month" showValue className="w-panel-xs" />
    </div>
  );
}
