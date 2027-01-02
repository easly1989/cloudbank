package io.github.easly1989.cloudbank.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp

// The register on a phone with the numbers of the web pages (RegisterPhone.module.css, #921).

private val small = TextStyle(fontSize = 12.sp, lineHeight = 1.4.em)
private val second = TextStyle(fontSize = 13.sp, lineHeight = 1.4.em)
private val first = TextStyle(fontSize = 15.sp, lineHeight = 1.4.em, fontWeight = FontWeight.SemiBold)
private val figure = first.copy(fontFamily = FontFamily.Monospace)

/** The balances are the list's first item, so a row's place in the list is one more. */
private const val ABOVE = 1

@Composable
internal fun RegisterScreen(register: RegisterModel, texts: Texts, onAdd: () -> Unit) = Column(Modifier.fillMaxSize().background(colors.shell)) {
    TopBar(register, texts, onAdd)
    if (!register.live) LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp).semantics { contentDescription = texts.starting })
    val account = register.account ?: return@Column
    val list = rememberLazyListState()
    LaunchedEffect(register.place) {
        // Not at the very top: the day's header is there.
        register.place?.let { list.scrollToItem(if (it.row == 0) 0 else it.row + ABOVE, -120) }
    }
    LaunchedEffect(list, register.live) {
        snapshotFlow { list.layoutInfo.visibleItemsInfo.run { (firstOrNull()?.index ?: 0) to (lastOrNull()?.index ?: 0) } }
            .collect { (from, to) -> register.visible((from - ABOVE).coerceAtLeast(0)..(to - ABOVE).coerceAtLeast(0)) }
    }
    val today = register.today()
    Box {
        LazyColumn(Modifier.fillMaxSize().semantics { contentDescription = texts.ledger }, list) {
            item(contentType = "balances") { Balances(register, account, texts) }
            items(register.total, contentType = { if (register.row(it) == null) "loading" else "row" }) { at ->
                val row = register.row(at)
                if (row == null) Waiting(texts)
                else Column {
                    if (register.startsDay(at)) DayHead(dayTitle(row.date, today, register.dates, texts))
                    val ends = at == register.total - 1 || register.startsDay(at + 1)
                    RowCard(row, account, register, texts, future = row.date > today, ends)
                }
            }
            if (register.live && register.total == 0) item { Nothing(if (register.search.isBlank()) texts.empty else texts.noMatch) }
        }
        HeldDay(list, register) { dayTitle(it, today, register.dates, texts) }
    }
}

private fun RegisterModel.startsDay(at: Int): Boolean {
    val row = row(at) ?: return false
    return at == 0 || row(at - 1)?.date != row.date
}

@Composable
private fun TopBar(register: RegisterModel, texts: Texts, onAdd: () -> Unit) {
    var searching by remember { mutableStateOf(register.search != "") } // Android may have made the screen again
    var choosing by remember { mutableStateOf(false) }
    var jumping by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().height(52.dp).background(colors.surface).padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        if (searching) {
            val focus = remember { FocusRequester() }
            LaunchedEffect(Unit) { focus.requestFocus() }
            TypedText(register.search, register::search, Modifier.weight(1f).focusRequester(focus), texts.search, hint = true)
            BarButton(Icons.close, texts.clear) {
                searching = false
                if (register.search != "") register.search("")
            }
        } else {
            Box(Modifier.weight(1f)) {
                Row(
                    Modifier.fillMaxHeight().clickable(enabled = register.accounts.size > 1 && register.live, onClickLabel = texts.account) { choosing = true },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(register.account?.name ?: "CloudBank", Modifier.weight(1f, fill = false), colors.text, fontSize = 17.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (register.accounts.size > 1) Icon(Icons.down, null, Modifier.padding(start = 4.dp).size(18.dp), colors.dimmed)
                }
                DropdownMenu(choosing, { choosing = false }) {
                    register.accounts.filter { !it.closed }.forEach {
                        DropdownMenuItem({ Text(it.name) }, { choosing = false; register.choose(it) })
                    }
                }
            }
            BarButton(Icons.search, texts.search, register.live) { searching = true }
            BarButton(Icons.calendar, texts.jump, register.live) { jumping = true }
            Box(
                Modifier.padding(start = 4.dp).size(40.dp).clip(RoundedCornerShape(8.dp)).background(accentFill)
                    .clickable(enabled = register.account != null, onClickLabel = texts.add, onClick = onAdd),
                Alignment.Center,
            ) { Icon(Icons.plus, texts.add, Modifier.size(20.dp), Color.White) }
        }
    }
    Line(colors.border)
    if (jumping) DayPicker(register.today(), texts, { jumping = false }) { register.jump(it) }
}

@Composable
private fun BarButton(icon: ImageVector, name: String, enabled: Boolean = true, onClick: () -> Unit) =
    IconButton(onClick, enabled = enabled) { Icon(icon, name, Modifier.size(20.dp)) }

@Composable
private fun Balances(register: RegisterModel, account: Account, texts: Texts) {
    val summary = register.summary ?: return
    Column(Modifier.background(colors.surface)) {
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
            listOf(texts.reconciled to summary.bank, texts.today to summary.today, texts.future to summary.future).forEachIndexed { at, (label, value) ->
                if (at > 0) Box(Modifier.width(1.dp).fillMaxHeight().background(colors.rule))
                Column(Modifier.weight(1f).padding(12.dp, 8.dp, 12.dp, 10.dp).semantics(mergeDescendants = true) { }) {
                    Text(label, color = colors.dimmed, style = small, fontWeight = FontWeight.Medium)
                    Text(account.format(value), color = negativeOnly(value), style = figure, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        Line(colors.border)
    }
}

@Composable
private fun DayHead(title: String, modifier: Modifier = Modifier) = Column(modifier.fillMaxWidth().background(colors.shell)) {
    Text(title, Modifier.padding(16.dp, 8.dp, 16.dp, 5.dp).semantics { heading() }, colors.dimmed, style = small, fontWeight = FontWeight.SemiBold)
    Line(colors.border)
}

/** The day at the top stays there while its rows scroll, and the next one pushes it up. */
@Composable
private fun HeldDay(list: LazyListState, register: RegisterModel, title: (String) -> String) {
    val day by remember(list, register) {
        derivedStateOf {
            val at = list.firstVisibleItemIndex - ABOVE
            if (at < 0) null else register.row(at)?.date
        }
    }
    // The list has the same words for a screen reader.
    DayHead(title(day ?: return), Modifier.clearAndSetSemantics { }.layout { measurable, constraints ->
        val head = measurable.measure(constraints)
        layout(head.width, head.height) {
            val next = list.layoutInfo.visibleItemsInfo.firstOrNull { it.offset > 0 && register.startsDay(it.index - ABOVE) }
            head.place(0, if (next == null) 0 else (next.offset - head.height).coerceAtMost(0))
        }
    })
}

@Composable
private fun RowCard(row: Transaction, account: Account, register: RegisterModel, texts: Texts, future: Boolean, ends: Boolean) {
    val arrived = row.id == register.arrived
    val dimmed = if (arrived) colors.onArrival else colors.dimmed
    Column(Modifier.background(if (arrived) colors.arrival else colors.surface).semantics(mergeDescendants = true) { }) {
        Column(Modifier.fillMaxWidth().heightIn(min = 59.dp).padding(16.dp, 8.dp, 16.dp, 9.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(Modifier.weight(1f), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
                    if (row.transferId != null) Icon(Icons.exchange, null, Modifier.size(15.dp), colors.text)
                    else if (row.fromMail) Icon(Icons.mail, texts.fromMail, Modifier.size(15.dp), dimmed)
                    val who = if (row.transferId != null) register.accounts.find { it.id == row.transferAccountId }?.name ?: texts.transfer else row.payeeName
                    Text(
                        who.ifEmpty { texts.noPayee }, style = first, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        color = if (who == "") dimmed else colors.text, fontWeight = if (who == "") FontWeight.Medium else FontWeight.SemiBold,
                    )
                }
                Text(account.format(row.amount), style = figure, maxLines = 1, color = if (row.amount > 0) colors.positive else negativeOnly(row.amount))
            }
            Row(Modifier.padding(top = 2.dp), Arrangement.spacedBy(12.dp)) {
                Row(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
                    if (future) Icon(Icons.clock, texts.future, Modifier.padding(top = 3.dp).size(12.dp), dimmed)
                    Text(details(row, register.dates, future, texts), style = second, color = dimmed, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                Row(Modifier.padding(top = 1.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
                    if (row.attachmentCount > 0) Icon(Icons.paperclip, texts.attachments, Modifier.size(13.dp), dimmed)
                    Icons.statuses.getOrNull(row.status)?.let { Icon(it, texts.statuses[row.status], Modifier.size(13.dp), dimmed) }
                    Text(
                        account.format(row.runningBalance), style = small, fontFamily = FontFamily.Monospace, maxLines = 1,
                        color = if (row.runningBalance < 0) colors.negative else dimmed,
                    )
                }
            }
        }
        Line(if (ends) colors.border else colors.rule)
    }
}

/** The date, the category and as much of the memo as two lines hold. */
@Composable
private fun details(row: Transaction, dates: String, future: Boolean, texts: Texts) = buildAnnotatedString {
    withStyle(SpanStyle(fontStyle = if (future) FontStyle.Italic else null)) { append(inForm(row.date, dates)) }
    append(" · ")
    val category = when {
        row.transferId != null -> texts.transfer
        row.isSplit -> texts.split
        else -> row.categoryName
    }
    if (category != "") withStyle(SpanStyle(colors.text)) { append(category) }
    else withStyle(SpanStyle(colors.attention, fontWeight = FontWeight.SemiBold)) { append(texts.needsCategory) }
    if (row.memo != "") append(" · ${row.memo}")
    if (row.tags.isNotEmpty()) append(" · " + row.tags.joinToString(" ") { "#$it" })
}

@Composable
private fun negativeOnly(amount: Long) = if (amount < 0) colors.negative else colors.text

/** A row whose page is on its way. */
@Composable
private fun Waiting(texts: Texts) = Column(Modifier.fillMaxWidth().background(colors.surface).semantics { contentDescription = texts.loading }) {
    Column(Modifier.height(59.dp).padding(16.dp, 14.dp), Arrangement.spacedBy(10.dp)) {
        listOf(1f, 0.6f).forEach { Box(Modifier.fillMaxWidth(it).height(10.dp).background(colors.border, RoundedCornerShape(5.dp))) }
    }
    Line(colors.rule)
}

@Composable
private fun Nothing(text: String) = Text(text, Modifier.padding(16.dp, 32.dp), colors.dimmed, fontSize = 15.sp)

@Composable
internal fun Line(color: Color, height: Dp = 1.dp) = Box(Modifier.fillMaxWidth().height(height).background(color))
