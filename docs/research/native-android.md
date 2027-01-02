# Native screens against web pages in the Android app

**Measured:** 2027-01-02, on a Galaxy S24 Ultra (SM-S928B, Android 17, 120 Hz), connected by cable.
**For:** #1098, step 1 of #1093.
**Scripts:** [`native/measure.sh`](../../native/measure.sh), explained in [`native/README.md`](../../native/README.md#times).

## The question

Today's app shows CloudBank's web pages in a WebView, over the server inside the
app. Are native screens over the same server enough faster to build them all?

## The data

- Both apps as release builds, with the same server and the same backup of 57,000
  made-up transactions in one account.
- Ten runs of each, one app after the other, after one start that does not count.
  The app is stopped before each start, but the phone has run it before. The first
  start after the phone itself starts was not measured.
- Native: Kotlin 2.5.0 and Compose Multiplatform 1.13.0.

## Results

Median, and the worst of ten in brackets. Times are from the start of the app's process
unless the line says otherwise.

| | Native | Today |
|---|---:|---:|
| First frame (from Android's own log) | 120 ms (128) | 108 ms (116) |
| The rows of the last time are shown | 105 ms (110) | none |
| The server answers | 116 ms (134) | 130 ms (144) |
| The register's first answer | 151 ms (168) | 445 ms (519) |
| **The first usable rows are drawn** | **182 ms (195)** | **756 ms (825)** |
| Frames per second of a fling | 120.2 (119.1) | 120.2 (120.1) |
| Longest wait for a frame | 8.5 ms (16.6) | 8.3 ms (8.3) |
| How long the list moves after a fling | 1.4 s (1.4) | 3.2 s (3.3) |
| Memory after ten flings, server included (one run) | 163 MB | 449 MB |
| **From "Save" to the new row** | **132 ms (156)** | **258 ms (353)** |
| The same, when each save waits for the disk (`synchronous=FULL`) | 141 ms (155) | 274 ms (362) |

- Scrolling is equal. Both reach what the screen can show. The films of three
  flings show no empty rows in either app.
- The list moves for a different time after the same touch, so the two feel
  different. Compose's fling can be adjusted.
- In today's app the server takes 130 of the 756 ms. In the native app it takes
  116 of 182 ms.
- Waiting for the disk costs about 10 ms for each save in the native app.

### Lines

Without comments and empty lines, the phone's list with its paging and days is 880 lines of
TypeScript (`RegisterPhoneList`, `registerPaging`, `registerDays`, `registerTheme`)
and 476 of Kotlin (`Register`, `RegisterScreen`, `Days`, `Money`): 0.54 for each web
line. The native list does less: no selecting, no filters, no bank row. So the real
number is higher. The simple form cannot be compared with the complete one.

## Verdict

Opening and saving are clearly faster, and memory is about a third. Scrolling is not
faster. The plan was to stop and ask in that case. The owner chose to go on, with every
screen native before the first release.

- The faster start of the server (step 4) need not come first: 182 ms is under the
  limit of 300 ms. The first start after the phone starts has to be measured there.
- The app on the phone will write with `synchronous=FULL` (step 3).
- Count the lines again after the complete register (step 5). Above 0.8 for each web
  line, the plan is estimated again.
