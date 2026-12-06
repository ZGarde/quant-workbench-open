"""European spot-index option analytics. Prices are index points, rates are decimals."""

from __future__ import annotations

import math


_SQRT_TWO = math.sqrt(2)
_SQRT_TWO_PI = math.sqrt(2 * math.pi)


def _cdf(value: float) -> float:
    return math.erfc(-value / _SQRT_TWO) / 2


def _finite(value: object) -> float:
    if isinstance(value, bool):
        raise ValueError("请输入有限数值")
    try:
        result = float(value)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("请输入有限数值") from exc
    if not math.isfinite(result):
        raise ValueError("请输入有限数值")
    return result


def _unavailable(status: str) -> dict:
    return dict.fromkeys(("iv", "delta", "gamma", "vega", "theta")) | {"status": status}


def option_metrics(kind, strike, premium, spot, days_to_expiry, rate=0.02, dividend_yield=0.0) -> dict:
    """Infer BSM IV and local Greeks for one long option on ACT/365F.

    Continuous annual risk-free and dividend yields. Delta and gamma per spot
    point, vega per one percentage point of IV, theta per elapsed calendar day.
    The input tenor is measured at the quote date. Unidentifiable results are null.
    """
    if any(x is None for x in (strike, premium, spot, days_to_expiry, rate, dividend_yield)):
        return _unavailable("missing_input")
    try:
        strike, premium, spot, days, r, q = map(
            _finite, (strike, premium, spot, days_to_expiry, rate, dividend_yield)
        )
        if kind not in ("C", "P") or strike <= 0 or spot <= 0:
            return _unavailable("invalid_input")
        if days <= 0:
            return _unavailable("expired")
        if premium <= 0:
            return _unavailable("nonpositive_premium")
        t = days / 365
        yield_factor = math.exp(-q * t)
        discounted_spot = spot * yield_factor
        discounted_strike = strike * math.exp(-r * t)
        sign = 1 if kind == "C" else -1
        parity = discounted_spot - discounted_strike
        lower = max(sign * parity, 0.0)
        upper = discounted_spot if kind == "C" else discounted_strike
        if premium < lower or premium > upper:
            return _unavailable("outside_price_bounds")
        if premium == lower or premium == upper:
            return _unavailable("at_price_bound")

        # Solve in total standard deviation. Price the out-of-the-money side
        # directly and use parity for the other side to retain its time value.
        log_moneyness = math.log(discounted_spot) - math.log(discounted_strike)
        otm_sign = -1 if parity > 0 else 1
        target = premium - lower
        lo, hi = 0.0, 32.0
        for _ in range(64):
            width = (lo + hi) / 2
            d1 = log_moneyness / width + width / 2
            d2 = d1 - width
            time_value = otm_sign * (
                discounted_spot * _cdf(otm_sign * d1) - discounted_strike * _cdf(otm_sign * d2)
            )
            if time_value < target:
                lo = width
            else:
                hi = width
        width = (lo + hi) / 2
        sqrt_t = math.sqrt(t)
        iv = width / sqrt_t
        d1 = log_moneyness / width + width / 2
        d2 = d1 - width
        density = math.exp(-0.5 * d1 * d1) / _SQRT_TWO_PI
        delta = sign * yield_factor * _cdf(sign * d1)
        gamma = yield_factor * density / (spot * width)
        vega = discounted_spot * density * sqrt_t / 100
        theta = (
            -discounted_spot * density * iv / (2 * sqrt_t)
            + sign * (q * discounted_spot * _cdf(sign * d1) - r * discounted_strike * _cdf(sign * d2))
        ) / 365
        values = {"iv": iv, "delta": delta, "gamma": gamma, "vega": vega, "theta": theta}
        if all(math.isfinite(v) for v in values.values()):
            return {"status": "ok", **values}
    except (ValueError, ArithmeticError):
        pass
    return _unavailable("invalid_input")
