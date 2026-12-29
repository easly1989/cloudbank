package transaction

import "regexp"

// FuelToken matches a HomeBank fuel memo token: d=<odometer>, v=<volume>,
// p=<unit price>. Numbers may use a dot or comma decimal separator. The figures
// are the vehicle's: the vehicle report reads them from the rows linked to it.
var FuelToken = regexp.MustCompile(`(?i)\b([dvp])\s*=\s*([0-9]+(?:[.,][0-9]+)?)`)
