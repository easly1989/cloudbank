package io.github.easly1989.cloudbank.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

// A new transaction, in the order and with the numbers of the web pages' sheet (TransactionForm.tsx, entrySheetTheme.ts).

private const val DAY = 86_400_000L

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun EntrySheet(entry: EntryModel, texts: Texts, canSave: Boolean, dates: String, onSave: () -> Unit) {
    val draft = entry.draft
    if (!entry.open || draft == null) return
    val locked = entry.saving || entry.unanswered
    ModalBottomSheet(
        entry::close, Modifier, rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.surface, dragHandle = null,
    ) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.92f).padding(horizontal = 20.dp)) {
            Row(Modifier.padding(top = 12.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(texts.newTransaction, Modifier.weight(1f), colors.text, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                if (!locked) TextButton(entry::discard) { Text(texts.discard) }
                IconButton(entry::close) { Icon(Icons.close, texts.close, Modifier.size(20.dp)) }
            }
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()), Arrangement.spacedBy(14.dp)) {
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                    listOf(texts.expense, texts.income).forEachIndexed { at, name ->
                        SegmentedButton(draft.expense == (at == 0), { entry.change { copy(expense = at == 0) } }, SegmentedButtonDefaults.itemShape(at, 2), enabled = !locked) { Text(name) }
                    }
                }
                Choice(texts.payee, draft.payee?.name, entry.payees, { it.name }, texts, !locked, entry::choose)
                Labelled(texts.amount) {
                    Framed(!locked, 58.dp) {
                        Text(if (draft.expense) "−" else "+", Modifier.width(28.dp), if (draft.expense) colors.negative else colors.positive, fontSize = 24.sp, fontWeight = FontWeight.SemiBold)
                        TypedText(draft.amount, { typed -> entry.change { signed(typed) } }, Modifier.weight(1f), texts.amount, enabled = !locked, number = true, size = 26)
                        Text(draft.account.currencyCode, color = colors.dimmed, fontSize = 12.sp)
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Box(Modifier.weight(1f)) { Choice(texts.category, draft.category?.name, entry.categories, { it.name }, texts, !locked) { entry.change { copy(category = it) } } }
                    Box(Modifier.weight(1f)) {
                        var picking by remember { mutableStateOf(false) }
                        Labelled(texts.date) { Framed(!locked, onClick = { picking = true }) { Value(inForm(draft.date, dates)) } }
                        if (picking) DayPicker(draft.date, texts, { picking = false }) { entry.change { copy(date = it) } }
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Box(Modifier.weight(1f)) { Labelled(texts.account) { Framed(false) { Value(draft.account.name) } } }
                    Box(Modifier.weight(1f)) {
                        var picking by remember { mutableStateOf(false) }
                        Labelled(texts.status) { Framed(!locked, onClick = { picking = true }) { Value(texts.statuses[draft.status]) } }
                        DropdownMenu(picking, { picking = false }) {
                            texts.statuses.forEachIndexed { at, name -> DropdownMenuItem({ Text(name) }, { picking = false; entry.change { copy(status = at) } }) }
                        }
                    }
                }
                Labelled(texts.memo) {
                    Framed(!locked) { TypedText(draft.memo, { typed -> entry.change { copy(memo = typed) } }, Modifier.fillMaxWidth(), texts.memo, enabled = !locked, lines = 4) }
                }
            }
            val words = when {
                entry.unanswered -> texts.unanswered
                entry.refusal != null -> "${texts.notSaved} ${entry.refusal}"
                !canSave -> texts.starting
                else -> null
            }
            if (words != null) Text(
                words, Modifier.padding(top = 12.dp).semantics { liveRegion = LiveRegionMode.Polite },
                if (words == texts.starting) colors.dimmed else colors.attention, fontSize = 13.sp,
            )
            Button(onSave, Modifier.align(Alignment.End).padding(top = 12.dp, bottom = 20.dp).heightIn(min = 44.dp), canSave && !entry.saving && draft.minor != null, RoundedCornerShape(8.dp), filled) {
                Text(texts.save)
            }
        }
    }
}

/** A sign in front of the figure sets which way the money goes. */
private fun Draft.signed(typed: String) = when (typed.trimStart().firstOrNull()) {
    '+' -> copy(expense = false, amount = typed.trimStart().drop(1))
    '-', '−' -> copy(expense = true, amount = typed.trimStart().drop(1))
    else -> copy(amount = typed)
}

@Composable
private fun Labelled(name: String, field: @Composable () -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Text(name, color = colors.text, fontSize = 12.sp, lineHeight = 14.sp, fontWeight = FontWeight.Medium)
    field()
}

@Composable
private fun Framed(enabled: Boolean, height: Dp = 44.dp, onClick: (() -> Unit)? = null, inside: @Composable RowScope.() -> Unit) {
    val shape = RoundedCornerShape(8.dp)
    Row(
        Modifier.fillMaxWidth().heightIn(min = height).background(if (enabled) colors.surface else colors.shell, shape).border(1.dp, colors.border, shape)
            .then(if (onClick != null) Modifier.clickable(enabled, onClick = onClick) else Modifier).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, content = inside,
    )
}

@Composable
private fun Value(text: String?) = Text(text.orEmpty(), color = colors.text, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)

@Composable
internal fun TypedText(
    text: String, onType: (String) -> Unit, modifier: Modifier, name: String, hint: Boolean = false, enabled: Boolean = true, number: Boolean = false, size: Int = 15, lines: Int = 1,
) = Box(modifier, Alignment.CenterStart) {
    if (text == "" && hint) Text(name, Modifier.clearAndSetSemantics { }, color = colors.dimmed, fontSize = size.sp, maxLines = 1)
    BasicTextField(
        text, onType, Modifier.fillMaxWidth().semantics { contentDescription = name }, enabled,
        textStyle = TextStyle(colors.text, size.sp, if (number) FontWeight.SemiBold else null, fontFamily = if (number) FontFamily.Monospace else null),
        keyboardOptions = if (number) KeyboardOptions(keyboardType = KeyboardType.Decimal) else KeyboardOptions.Default,
        singleLine = lines == 1, maxLines = lines, cursorBrush = SolidColor(colors.accent),
    )
}

/** A field that opens a list with a search. */
@Composable
private fun <T> Choice(name: String, value: String?, all: List<T>, nameOf: (T) -> String, texts: Texts, enabled: Boolean, onPick: (T?) -> Unit) {
    var picking by remember { mutableStateOf(false) }
    Labelled(name) { Framed(enabled, onClick = { picking = true }) { Value(value) } }
    if (!picking) return
    var typed by remember { mutableStateOf("") }
    fun pick(what: T?) {
        picking = false
        onPick(what)
    }
    Dialog({ picking = false }, DialogProperties(usePlatformDefaultWidth = false)) {
        Column(Modifier.fillMaxSize().background(colors.surface).safeDrawingPadding()) {
            Row(Modifier.padding(start = 16.dp, end = 4.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                TypedText(typed, { typed = it }, Modifier.weight(1f), name, hint = true)
                IconButton({ picking = false }) { Icon(Icons.close, texts.close, Modifier.size(20.dp)) }
            }
            Line(colors.border)
            val found = remember(typed, all) { all.filter { nameOf(it).contains(typed.trim(), ignoreCase = true) } }
            LazyColumn {
                if (typed == "") item { Option(texts.none) { pick(null) } }
                items(found) { Option(nameOf(it)) { pick(it) } }
            }
        }
    }
}

@Composable
private fun Option(name: String, onClick: () -> Unit) =
    Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(onClick = onClick).padding(horizontal = 16.dp), Alignment.CenterStart) { Value(name) }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DayPicker(date: String, texts: Texts, onClose: () -> Unit, onPick: (String) -> Unit) {
    val state = rememberDatePickerState(initialSelectedDateMillis = dayNumber(date) * DAY)
    DatePickerDialog(
        onClose,
        confirmButton = {
            TextButton({
                state.selectedDateMillis?.let { onPick(dateOf(it / DAY)) }
                onClose()
            }) { Text(texts.confirm) }
        },
        dismissButton = { TextButton(onClose) { Text(texts.cancel) } },
    ) { DatePicker(state) }
}
