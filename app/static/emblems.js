// Line drawings on a 24 by 24 grid. The names must match EMBLEMS in app/config.py.
const PATHS = {
  hourglass: "M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9M10 18.5h4",
  pyramid: "M12 4 3 20h18zM12 4l4.5 16M7.6 12h6.6",
  helmet: "M5 13a7 7 0 0 1 14 0v7h-4v-5l-3-2-3 2v5H5zM12 6V3M7.500 4c2.500-2.300 6.500-2.300 9 0",
  gear: "M12 2.500v3M12 18.500v3M2.500 12h3M18.500 12h3M5.300 5.300l2.100 2.100M16.600 16.600l2.100 2.100M5.300 18.700l2.100-2.100M16.600 7.400l2.100-2.100M18.500 12a6.500 6.500 0 1 1-13 0 6.500 6.500 0 0 1 13 0zM14.500 12a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0z",
  crown: "M4.500 19.500h15M4.500 16 3 6.500l5 4 4-6.500 4 6.500 5-4L19.500 16z",
  citadel: "M4 21V9h3V6h3v3h4V6h3v3h3v12zM10 21v-4a2 2 0 0 1 4 0v4M12 9V2.500l3.500 1.500L12 5.500",
  portal: "M12 12c0-1.500 2.500-1.500 2.500.5S12 16 10 15s-2.500-4 0-6 7-1 8 2-1 8-6 8.500S3.500 16 4 11s5-8 10-7",
  scroll: "M7 3h11v14a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-1h9v1a3 3 0 0 0 3 3M7 3a2 2 0 0 0-2 2v11M9 8h5.500M9 12h5.500",
  heart: "M12 20S3.500 14.500 3.500 8.800A4.600 4.600 0 0 1 12 6.500a4.600 4.600 0 0 1 8.500 2.300C20.500 14.500 12 20 12 20z",
  skull: "M5 11a7 7 0 0 1 14 0c0 2.500-1 4-2.500 5v4h-9v-4C6 15 5 13.500 5 11zM10.500 20v-2.500M13.500 20v-2.500M9 11.500h.1M14.900 11.500h.1",
  question: "M8 8.500a4 4 0 1 1 6 3.500c-1.500.9-2 1.600-2 3.200M12 19.500h.1",
  eye: "M2 12s3.500-6.500 10-6.500S22 12 22 12s-3.500 6.500-10 6.500S2 12 2 12zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  bolt: "M13 2 5 13.500h6L10 22l9-12h-6.500z",
  shield: "M12 3l8 3v6c0 5-3.500 8-8 9.500C7.500 20 4 17 4 12V6z",
  flame: "M12 2.500c1 4 5.500 6 5.500 11a5.500 5.500 0 0 1-11 0c0-2 1-3.500 2-4.500.5 2 1.500 2.500 2 2.500 0-3-.5-6 1.500-9z",
  star: "M12 3l2.700 5.800 6.300.8-4.600 4.300 1.200 6.200L12 17l-5.600 3.100 1.200-6.200L3 9.600l6.300-.8z",
};

export function svg(tag, attributes, ...children) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...children);
  return node;
}

const initials = (name) => {
  const words = name.split(name.includes(" ") ? /\s+/ : "-");
  return (words.length > 1 ? words[0][0] + words.at(-1)[0] : name.slice(0, 2)).toUpperCase();
};

/** A round badge with the person's emblem, or their initials if they have none. */
export function badge(person) {
  const node = document.createElement("span");
  node.className = "badge";
  node.setAttribute("aria-hidden", "true");
  if (person.color) node.style.setProperty("--own", person.color);
  const path = PATHS[person.emblem];
  node.append(path ? svg("svg", { viewBox: "0 0 24 24" }, svg("path", { d: path })) : initials(person.name));
  return node;
}
