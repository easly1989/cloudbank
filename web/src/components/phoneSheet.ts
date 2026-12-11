import classes from "./PhoneBar.module.css";

// Under the bar (150) and over the app's header (100): the bar and its raised
// disc stay whole over an open sheet, whose bottom edge is the bar's top.
export const SHEET_Z = 140;

/** A sheet that stops at the bar, as Menu and More do: a page's own (the register's filters, #921). */
export const phoneSheetClassNames = {
  overlay: classes.above,
  inner: classes.above,
  content: classes.sheet,
  header: classes.sheetHead,
  title: classes.sheetTitle,
};
