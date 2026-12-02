"""Unit tests for the week helpers that prepare the forecast input.

A week starts on Sunday and ends on Saturday. Only weeks that have ended are
sent to the forecasting model, and a week with no approved expenses counts as 0.
"""
from datetime import date, datetime
from decimal import Decimal

from app.services.finance_service import completed_weeks, week_start, weekly_totals


# ---------- week_start ----------
def test_week_start_returns_the_sunday_of_the_week():
    # Wednesday 25 Nov 2026 is in the week that starts on Sunday 22 Nov.
    assert week_start(date(2026, 11, 25)) == date(2026, 11, 22)


def test_week_start_keeps_a_sunday_as_it_is():
    assert week_start(date(2026, 11, 22)) == date(2026, 11, 22)


def test_saturday_is_the_last_day_of_the_week():
    assert week_start(date(2026, 11, 28)) == date(2026, 11, 22)


def test_week_start_accepts_a_datetime():
    assert week_start(datetime(2026, 11, 25, 14, 30)) == date(2026, 11, 22)


# ---------- completed_weeks ----------
def test_completed_weeks_leaves_out_the_current_week():
    # On Saturday 28 Nov, the week of 22 Nov has not ended yet.
    weeks = completed_weeks(date(2026, 11, 28), 4)
    assert weeks == [
        date(2026, 10, 25),
        date(2026, 11, 1),
        date(2026, 11, 8),
        date(2026, 11, 15),
    ]
    assert date(2026, 11, 22) not in weeks


def test_completed_weeks_returns_the_number_asked():
    assert len(completed_weeks(date(2026, 11, 28), 8)) == 8


# ---------- weekly_totals ----------
def test_weekly_totals_adds_each_expense_to_its_week():
    weeks = [date(2026, 11, 8), date(2026, 11, 15)]
    expenses = [
        (date(2026, 11, 9), Decimal("100.50")),
        (date(2026, 11, 14), Decimal("200")),  # Saturday: still the week of 8 Nov
        (date(2026, 11, 15), Decimal("50")),  # Sunday: the next week
    ]
    assert weekly_totals(expenses, weeks) == [Decimal("300.50"), Decimal("50")]


def test_a_week_without_expenses_is_zero():
    weeks = [date(2026, 11, 8), date(2026, 11, 15)]
    expenses = [(date(2026, 11, 16), Decimal("75"))]
    assert weekly_totals(expenses, weeks) == [Decimal("0"), Decimal("75")]


def test_expenses_outside_the_weeks_are_ignored():
    weeks = [date(2026, 11, 8)]
    expenses = [
        (date(2026, 11, 7), Decimal("999")),  # the Saturday before
        (date(2026, 11, 10), Decimal("40")),
        (date(2026, 11, 22), Decimal("999")),  # the current week
    ]
    assert weekly_totals(expenses, weeks) == [Decimal("40")]