@ResetPassword @mail @regression
Feature: Reset Password Feature
  Scenario: verified user can reset the password
    Given I have a disposable Gmail account that is verified
    When I request a password reset for the generated email
    And I open the delivered password reset link
    And I reset and confirm the password as "StrongPass123New"
    And I log in with the generated email and password "StrongPass123New"
    Then I should be authenticated on the products page

  Scenario: unverified user can reset the password
    Given I have a disposable Gmail account that is unverified
    When I request a password reset for the generated email
    And I open the delivered password reset link
    And I reset and confirm the password as "StrongPass123New"
    And I log in with the generated email and password "StrongPass123New"
    Then I should be authenticated on the products page
    And the reset should have verified the account
