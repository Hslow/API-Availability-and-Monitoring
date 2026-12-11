/** Tiny response-time trend. A gap and a red mark where the endpoint did not answer. */
interface Props { values: (number | null)[]; width?: number; height?: number }

export function Sparkline({ values, width = 96, height = 24 }: Props) {
  const nums = values.filter((v): v is number => v !== null);
  if (values.length < 2) return <span className="muted small">collecting&hellip;</span>;
  const max = Math.max(1, ...nums);
  const step = width / (values.length - 1);
  const y = (v: number) => height - 3 - (v / max) * (height - 8);

  const segments: string[] = [];
  let current: string[] = [];
  values.forEach((v, i) => {
    if (v === null) { if (current.length) segments.push(current.join(" ")); current = []; }
    else current.push(`${(i * step).toFixed(1)},${y(v).toFixed(1)}`);
  });
  if (current.length) segments.push(current.join(" "));

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img"
         aria-label={`Response times, last ${values.length} checks, up to ${max} milliseconds`}>
      {segments.map((pts, i) => (pts.includes(" ")
        ? <polyline key={i} points={pts} fill="none" stroke="#1F4E79" strokeWidth="1.5" />
        : <circle key={i} cx={pts.split(",")[0]} cy={pts.split(",")[1]} r="1.6" fill="#1F4E79" />))}
      {values.map((v, i) => v === null && <rect key={`d${i}`} x={i * step - 1.5} y={height - 4} width="3" height="4" fill="#B3392F" />)}
    </svg>
  );
}
