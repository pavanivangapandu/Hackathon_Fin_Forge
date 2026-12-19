"""
FinTrust Credit Risk Model — Reference Python Scikit-learn Trainer
Matches the in-process Random Forest model executed by server/mlEngine.ts.
No sensitive personal attributes are used.
"""

import json
import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import train_test_split
from sklearn.metrics import accuracy_score, classification_report, confusion_matrix


def generate_synthetic_dataset(n_samples: int = 1200, seed: int = 42):
    rng = np.random.default_rng(seed)
    X = []
    y = []

    for _ in range(n_samples):
        monthly_income = float(rng.integers(15000, 180000))
        requested_amount = float(rng.integers(10000, 450000))
        existing_debt = float(rng.integers(0, int(monthly_income * 0.55)))
        repayment_history = float(rng.integers(35, 100))
        tenure_months = float(rng.choice([6, 12, 18, 24, 36, 48]))
        stability = float(rng.choice([0, 1, 2, 3], p=[0.12, 0.23, 0.30, 0.35]))

        proposed_emi = requested_amount / tenure_months
        dti = (existing_debt + proposed_emi) / max(monthly_income, 1.0)
        loan_to_annual = requested_amount / max(monthly_income * 12.0, 1.0)

        risk_score = 0.0
        risk_score += dti * 52.0
        risk_score += (100.0 - repayment_history) * 0.45
        risk_score += loan_to_annual * 22.0
        risk_score += (3.0 - stability) * 6.5
        risk_score += float(rng.normal(0, 3.0))

        if risk_score < 32.0:
            label = 0  # Low Risk
        elif risk_score < 52.0:
            label = 1  # Medium Risk
        else:
            label = 2  # High Risk

        X.append([monthly_income, requested_amount, existing_debt, repayment_history, tenure_months, stability])
        y.append(label)

    return np.array(X), np.array(y)


def train_and_evaluate():
    X, y = generate_synthetic_dataset()
    X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42, stratify=y)

    clf = RandomForestClassifier(n_estimators=15, max_depth=7, min_samples_leaf=4, random_state=42)
    clf.fit(X_train, y_train)
    preds = clf.predict(X_test)

    report = {
        "accuracy": round(float(accuracy_score(y_test, preds)), 4),
        "confusion_matrix": confusion_matrix(y_test, preds).tolist(),
        "classification_report": classification_report(
            y_test, preds, target_names=["Low Risk", "Medium Risk", "High Risk"], output_dict=True
        ),
        "feature_importances": dict(
            zip(
                [
                    "monthly_income",
                    "requested_amount",
                    "existing_debt",
                    "repayment_history",
                    "loan_tenure",
                    "employment_stability",
                ],
                [round(float(v), 4) for v in clf.feature_importances_],
            )
        ),
    }
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    train_and_evaluate()
