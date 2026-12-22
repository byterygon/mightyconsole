// The little that the component table of the guidelines (§4.12) does not say yet.

/** The table has an order but no headings: a group starts at the item named here, in table order. */
export const GROUPS: readonly (readonly [first: string, title: string])[] = [
  ["Button", "Do something"],
  ["Input", "Type something in"],
  ["Select", "Choose something"],
  ["DatePicker", "Dates, files and forms"],
  ["InfoHint", "Explain something"],
  ["DropdownMenu", "Menus"],
  ["Dialog", "Ask, tell, confirm"],
  ["Skeleton", "Waiting and progress"],
  ["Tabs", "Get around"],
  ["Resizable", "Arrange a page"],
  ["Table", "Show facts and lists"],
  ["JsonViewer", "Show code, logs and charts"],
  ["Avatar", "People and icons"],
];

/** Components without a row of their own, and the item they are listed after. Empty is the goal. */
export const NOT_IN_TABLE: Readonly<Record<string, string>> = { Code: "CodeBlock" };

/** "For X use Y" of a manifest that the guidelines contradict; left out until the manifest is corrected. */
export const AGAINST: Readonly<Record<string, readonly string[]>> = {
  // "For messages that need attention": §4.9 says a toast never does that.
  StatusBar: ["Toast"],
};
